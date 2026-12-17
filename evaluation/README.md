# Redundo evaluation

The deterministic evaluation set is synthetic and checked into the repository. Each case records the expected target, helper, result, and reason. It exists to prevent claims about pilot quality from being inferred from unit tests.

For each release candidate, record:

- precision: actionable reviewed suggestions divided by reviewed suggestions;
- recall on known duplicates: expected helpers ranked first divided by eligible labeled duplicates;
- warning burden: findings per change and clean changes that receive a finding;
- runtime and memory: hardware, file count, revisions, cold/repeated state;
- agent discovery: whether fresh agent sessions found the helper before writing.

Do not count unsupported, ambiguous, or unreviewed cases as successful findings. Keep ambiguous cases separate and report raw counts. The initial target from the project plan is at least 20 labeled Git cases, including at least five real examples where available, and at least 80% precision across reviewed warnings.
