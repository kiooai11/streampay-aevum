// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title StreamPay Vault — confirmation-of-payee streaming payroll in tUSD8
/// @notice Aevum Builder Challenge #1 (QDay Aevum Testnet, chain 44005).
///
/// One complete payment flow, three tracks in one contract:
///  1. Payroll & Vesting — an employer fully funds a salary stream up front;
///     the employee claims the vested part at any second, no payday batch.
///  2. Confirmation of Payee — employees register a human name bound to
///     their address. A stream can only be created for a (name, address)
///     pair that matches the registry, so a mistyped or swapped address
///     reverts instead of silently paying the wrong person.
///  3. Native AI Assistants — an employer can delegate a capped, expiring
///     budget to an AI agent wallet. The agent can run payroll, but the
///     contract hard-caps how much it can ever commit.
///
/// Safety model: funds are escrowed at stream creation (no IOUs), there is
/// deliberately NO owner withdrawal function (nobody can seize escrow), a
/// guardian can pause new streams and claims in an emergency, and cancel
/// refunds only the unvested remainder — vested pay is always the employee's.

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

contract StreamPayVault {
    // ------------------------------------------------------------------ types
    struct Stream {
        address employer;
        address recipient;
        uint256 totalAmount;   // tUSD8 base units (6 decimals)
        uint256 claimedAmount;
        uint64 startTime;
        uint64 cliffTime;      // nothing vests before this
        uint64 endTime;        // fully vested at/after this
        bool cancelable;
        bool canceled;
        uint256 vestedAtCancel; // frozen vesting snapshot when canceled
    }

    struct AgentBudget {
        uint256 cap;        // max total the agent may commit
        uint256 spent;      // total committed so far
        uint64 expiresAt;   // delegation expiry
    }

    // ------------------------------------------------------------------ state
    IERC20 public immutable token; // tUSD8 on Aevum Testnet
    address public guardian;
    bool public paused;

    uint256 public nextStreamId = 1;
    mapping(uint256 => Stream) public streams;
    mapping(address => uint256[]) private _streamsOfRecipient;
    mapping(address => uint256[]) private _streamsOfEmployer;

    // Confirmation-of-payee registry: keccak256(lowercase name) -> address.
    mapping(bytes32 => address) public payeeByNameHash;
    mapping(address => bytes32) public nameHashOf;

    // employer -> agent -> budget
    mapping(address => mapping(address => AgentBudget)) public agentBudgets;

    uint256 private _lock = 1;

    // ----------------------------------------------------------------- events
    event PayeeRegistered(address indexed payee, bytes32 indexed nameHash, string name);
    event PayeeReleased(address indexed payee, bytes32 indexed nameHash);
    event StreamCreated(
        uint256 indexed streamId,
        address indexed employer,
        address indexed recipient,
        uint256 totalAmount,
        uint64 startTime,
        uint64 cliffTime,
        uint64 endTime,
        bool cancelable,
        address createdBy
    );
    event Claimed(uint256 indexed streamId, address indexed recipient, uint256 amount, address triggeredBy);
    event StreamCanceled(uint256 indexed streamId, uint256 refundedToEmployer, uint256 vestedKeptByRecipient);
    event AgentBudgetSet(address indexed employer, address indexed agent, uint256 cap, uint64 expiresAt);
    event AgentBudgetRevoked(address indexed employer, address indexed agent);
    event Paused(address indexed guardian);
    event Unpaused(address indexed guardian);
    event GuardianChanged(address indexed oldGuardian, address indexed newGuardian);

    // ----------------------------------------------------------------- errors
    error ZeroAddress();
    error ZeroAmount();
    error BadSchedule();
    error NameTaken();
    error NameTooShort();
    error AlreadyRegistered();
    error NotRegistered();
    error PayeeMismatch();       // name does not belong to that address
    error StreamNotFound();
    error NotEmployer();
    error NotCancelable();
    error AlreadyCanceled();
    error NothingToClaim();
    error ContractPaused();
    error NotGuardian();
    error AgentBudgetExceeded();
    error AgentBudgetExpired();
    error TransferFailed();
    error Reentrancy();
    error BatchTooLarge();
    error LengthMismatch();

    modifier onlyGuardian() {
        if (msg.sender != guardian) revert NotGuardian();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert ContractPaused();
        _;
    }

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address token_, address guardian_) {
        if (token_ == address(0) || guardian_ == address(0)) revert ZeroAddress();
        token = IERC20(token_);
        guardian = guardian_;
    }

    // ------------------------------------------------- confirmation of payee
    /// @notice Bind a human-readable name to msg.sender. Names are compared
    /// case-insensitively by the client: pass the lowercase form.
    function registerPayee(string calldata lowercaseName) external {
        bytes memory b = bytes(lowercaseName);
        if (b.length < 3 || b.length > 32) revert NameTooShort();
        if (nameHashOf[msg.sender] != bytes32(0)) revert AlreadyRegistered();
        bytes32 h = keccak256(b);
        if (payeeByNameHash[h] != address(0)) revert NameTaken();
        payeeByNameHash[h] = msg.sender;
        nameHashOf[msg.sender] = h;
        emit PayeeRegistered(msg.sender, h, lowercaseName);
    }

    function releasePayee() external {
        bytes32 h = nameHashOf[msg.sender];
        if (h == bytes32(0)) revert NotRegistered();
        delete payeeByNameHash[h];
        delete nameHashOf[msg.sender];
        emit PayeeReleased(msg.sender, h);
    }

    /// @notice The check a payer UI runs before signing: does this name
    /// really belong to this address?
    function verifyPayee(string calldata lowercaseName, address expected) external view returns (bool) {
        return expected != address(0) && payeeByNameHash[keccak256(bytes(lowercaseName))] == expected;
    }

    function resolvePayee(string calldata lowercaseName) external view returns (address) {
        return payeeByNameHash[keccak256(bytes(lowercaseName))];
    }

    // ------------------------------------------------------------ agent caps
    /// @notice Delegate a hard-capped, expiring payroll budget to an agent
    /// (e.g. an AI assistant wallet). The agent can create streams funded
    /// from the employer's allowance, never above `cap` in total.
    function setAgentBudget(address agent, uint256 cap, uint64 expiresAt) external {
        if (agent == address(0)) revert ZeroAddress();
        if (expiresAt <= block.timestamp) revert BadSchedule();
        AgentBudget storage b = agentBudgets[msg.sender][agent];
        b.cap = cap;
        b.expiresAt = expiresAt;
        // spent is intentionally preserved: raising/lowering the cap can
        // never reset what the agent already committed.
        emit AgentBudgetSet(msg.sender, agent, cap, expiresAt);
    }

    function revokeAgentBudget(address agent) external {
        AgentBudget storage b = agentBudgets[msg.sender][agent];
        b.cap = b.spent; // no headroom left, history preserved
        b.expiresAt = uint64(block.timestamp);
        emit AgentBudgetRevoked(msg.sender, agent);
    }

    // --------------------------------------------------------------- streams
    /// @notice Create one fully-funded salary stream. The recipient must be
    /// the registered owner of `payeeName` — confirmation of payee is
    /// enforced on-chain, not just in the UI.
    /// @dev Funds are pulled from the employer (msg.sender, or the employer
    /// who delegated budget to msg.sender as agent).
    function createStream(
        address employer,
        string calldata payeeName,
        address recipient,
        uint256 totalAmount,
        uint64 startTime,
        uint64 cliffTime,
        uint64 endTime,
        bool cancelable
    ) external whenNotPaused nonReentrant returns (uint256 streamId) {
        return _createStream(employer, payeeName, recipient, totalAmount, startTime, cliffTime, endTime, cancelable);
    }

    /// @notice One payroll run: up to 32 streams in a single transaction.
    function createStreamsBatch(
        address employer,
        string[] calldata payeeNames,
        address[] calldata recipients,
        uint256[] calldata totalAmounts,
        uint64 startTime,
        uint64 cliffTime,
        uint64 endTime,
        bool cancelable
    ) external whenNotPaused nonReentrant returns (uint256[] memory ids) {
        uint256 n = recipients.length;
        if (n == 0 || n > 32) revert BatchTooLarge();
        if (payeeNames.length != n || totalAmounts.length != n) revert LengthMismatch();
        ids = new uint256[](n);
        for (uint256 i = 0; i < n; i++) {
            ids[i] = _createStream(
                employer, payeeNames[i], recipients[i], totalAmounts[i], startTime, cliffTime, endTime, cancelable
            );
        }
    }

    function _createStream(
        address employer,
        string calldata payeeName,
        address recipient,
        uint256 totalAmount,
        uint64 startTime,
        uint64 cliffTime,
        uint64 endTime,
        bool cancelable
    ) internal returns (uint256 streamId) {
        if (employer == address(0) || recipient == address(0)) revert ZeroAddress();
        if (totalAmount == 0) revert ZeroAmount();
        if (endTime <= startTime || cliffTime < startTime || cliffTime > endTime) revert BadSchedule();
        // Confirmation of payee: the name must resolve to this recipient.
        if (payeeByNameHash[keccak256(bytes(payeeName))] != recipient) revert PayeeMismatch();

        if (msg.sender != employer) {
            // Agent path: enforce the delegated cap + expiry.
            AgentBudget storage b = agentBudgets[employer][msg.sender];
            if (block.timestamp > b.expiresAt) revert AgentBudgetExpired();
            if (b.spent + totalAmount > b.cap) revert AgentBudgetExceeded();
            b.spent += totalAmount;
        }

        streamId = nextStreamId++;
        streams[streamId] = Stream({
            employer: employer,
            recipient: recipient,
            totalAmount: totalAmount,
            claimedAmount: 0,
            startTime: startTime,
            cliffTime: cliffTime,
            endTime: endTime,
            cancelable: cancelable,
            canceled: false,
            vestedAtCancel: 0
        });
        _streamsOfRecipient[recipient].push(streamId);
        _streamsOfEmployer[employer].push(streamId);

        // Escrow the full amount up front: the salary is provably funded.
        if (!token.transferFrom(employer, address(this), totalAmount)) revert TransferFailed();

        emit StreamCreated(
            streamId, employer, recipient, totalAmount, startTime, cliffTime, endTime, cancelable, msg.sender
        );
    }

    /// @notice Vested amount at the current block time.
    function vestedAmount(uint256 streamId) public view returns (uint256) {
        Stream storage s = streams[streamId];
        if (s.employer == address(0)) revert StreamNotFound();
        if (s.canceled) return s.vestedAtCancel;
        if (block.timestamp < s.cliffTime) return 0;
        if (block.timestamp >= s.endTime) return s.totalAmount;
        // Linear from startTime; the cliff only gates the first release.
        return (s.totalAmount * (block.timestamp - s.startTime)) / (s.endTime - s.startTime);
    }

    function claimableAmount(uint256 streamId) public view returns (uint256) {
        Stream storage s = streams[streamId];
        if (s.employer == address(0)) revert StreamNotFound();
        uint256 vested = vestedAmount(streamId);
        return vested > s.claimedAmount ? vested - s.claimedAmount : 0;
    }

    /// @notice Claim everything vested so far. Anyone may trigger it (a
    /// keeper or the employer's agent), funds always go to the recipient.
    function claim(uint256 streamId) external whenNotPaused nonReentrant returns (uint256 amount) {
        Stream storage s = streams[streamId];
        if (s.employer == address(0)) revert StreamNotFound();
        amount = claimableAmount(streamId);
        if (amount == 0) revert NothingToClaim();
        s.claimedAmount += amount;
        if (!token.transfer(s.recipient, amount)) revert TransferFailed();
        emit Claimed(streamId, s.recipient, amount, msg.sender);
    }

    /// @notice Cancel a stream: unvested funds return to the employer,
    /// vested-but-unclaimed pay stays claimable by the recipient forever.
    function cancelStream(uint256 streamId) external nonReentrant {
        Stream storage s = streams[streamId];
        if (s.employer == address(0)) revert StreamNotFound();
        if (msg.sender != s.employer) revert NotEmployer();
        if (!s.cancelable) revert NotCancelable();
        if (s.canceled) revert AlreadyCanceled();

        uint256 vested = vestedAmount(streamId);
        s.canceled = true;
        s.vestedAtCancel = vested;
        uint256 refund = s.totalAmount - vested;
        if (refund > 0) {
            if (!token.transfer(s.employer, refund)) revert TransferFailed();
        }
        emit StreamCanceled(streamId, refund, vested);
    }

    // ------------------------------------------------------------------ views
    function streamsOfRecipient(address who) external view returns (uint256[] memory) {
        return _streamsOfRecipient[who];
    }

    function streamsOfEmployer(address who) external view returns (uint256[] memory) {
        return _streamsOfEmployer[who];
    }

    /// @notice Total escrow still held for all streams. Invariant checked in
    /// tests: token.balanceOf(this) == sum(total - claimed - refunded).
    function escrowBalance() external view returns (uint256) {
        return token.balanceOf(address(this));
    }

    // ----------------------------------------------------------------- safety
    function pause() external onlyGuardian {
        paused = true;
        emit Paused(msg.sender);
    }

    function unpause() external onlyGuardian {
        paused = false;
        emit Unpaused(msg.sender);
    }

    function setGuardian(address newGuardian) external onlyGuardian {
        if (newGuardian == address(0)) revert ZeroAddress();
        emit GuardianChanged(guardian, newGuardian);
        guardian = newGuardian;
    }
    // NOTE: there is intentionally no withdraw/sweep function. Escrowed
    // tUSD8 can only ever leave as a recipient claim or an unvested refund.
}
