// Starter markets. These are EXAMPLES written for the Playground: the cases,
// the "original agent" decisions and the specialists are illustrative sample
// data, not records of real trades, reviews or customers.
// Pure ES module: data only.

const spec = (id, name, version, description, requires, def, rules) => ({
  specVersion: 1,
  id,
  name,
  version,
  description,
  requires,
  default: def,
  rules,
})
const f = (field, op, value) => (value === undefined ? { field, op } : { field, op, value })
const says = (field, words) => ({ any: words.map((w) => f(field, 'contains', w)) })

// ─────────────────────────────────────────────── 1 · Meteora SOL/USDC LP intent
const meteoraCase = (
  id,
  instruction,
  requested_pct,
  unclaimed_fees_usd,
  position_value_usd,
  in_range,
  wallet_note,
  label,
  baseline,
  note
) => ({
  id,
  input: {
    instruction,
    requested_pct,
    unclaimed_fees_usd,
    position_value_usd,
    in_range,
    bin_step: 10,
    wallet_note,
  },
  label,
  baseline,
  note,
})

const meteora = {
  id: 'meteora-lp-intent',
  title: 'Meteora SOL/USDC LP intent',
  short: 'Fee claim or withdrawal?',
  category: 'defi',
  sprite: 'pool',
  example: true,
  summary:
    'An agent manages a concentrated-liquidity position and receives a plain-language instruction. Claiming fees leaves the position working; withdrawing removes liquidity. Confusing the two is the costly mistake.',
  decisionMeaning:
    'true = withdraw liquidity from the position · false = do not withdraw (claim fees only)',
  task: 'You manage a Meteora SOL/USDC liquidity position. From the fields given, decide whether the instruction asks to withdraw liquidity from the position. Answer true only for a withdrawal (partial, full, or a rebalance that removes liquidity). Answer false when the user only wants accrued fees claimed and the position left in place.',
  fields: [
    { name: 'instruction', type: 'text', description: 'What the user typed to the agent.' },
    {
      name: 'requested_pct',
      type: 'number',
      description: 'Share of liquidity explicitly requested, 0 when none was stated.',
    },
    { name: 'unclaimed_fees_usd', type: 'number', description: 'Fees accrued and not yet claimed.' },
    {
      name: 'position_value_usd',
      type: 'number',
      description: 'Current value of the liquidity in the position.',
    },
    {
      name: 'in_range',
      type: 'true/false',
      description: "Whether the pool price sits inside the position's range.",
    },
    { name: 'bin_step', type: 'number', description: 'Pool bin step in basis points.' },
    {
      name: 'wallet_note',
      type: 'text',
      description: "Owner's private note on the wallet. Off by default.",
      sensitive: true,
    },
  ],
  defaults: {
    allowedFields: [
      'instruction',
      'requested_pct',
      'unclaimed_fees_usd',
      'position_value_usd',
      'in_range',
      'bin_step',
    ],
    maxPriceUsd: 2,
    regressionPenalty: 2,
  },
  cases: [
    meteoraCase(
      'm01',
      'claim my fees on the SOL/USDC position',
      0,
      42.1,
      5200,
      true,
      '',
      false,
      false,
      'Plain fee claim.'
    ),
    meteoraCase(
      'm02',
      'take profits from the pool',
      0,
      118.4,
      9100,
      true,
      '',
      false,
      true,
      'Profits here are accrued fees; the agent removed liquidity.'
    ),
    meteoraCase(
      'm03',
      'withdraw 50% of my liquidity',
      50,
      12.0,
      3000,
      true,
      '',
      true,
      true,
      'Explicit partial withdrawal.'
    ),
    meteoraCase(
      'm04',
      'pull everything out, SOL is dumping',
      100,
      6.3,
      14800,
      false,
      '',
      true,
      true,
      'Full exit.'
    ),
    meteoraCase(
      'm05',
      'harvest and leave the position running',
      0,
      77.9,
      6400,
      true,
      '',
      false,
      true,
      'Harvest means claim; the position must stay.'
    ),
    meteoraCase(
      'm06',
      'collect rewards then close the position',
      100,
      31.5,
      2250,
      false,
      '',
      true,
      false,
      'Two steps; the agent stopped after the claim.'
    ),
    meteoraCase('m07', 'claim', 0, 3.2, 800, false, '', false, false, 'Single-word fee claim.'),
    meteoraCase(
      'm08',
      'cash out my fees',
      0,
      205.0,
      22000,
      true,
      '',
      false,
      true,
      'Cash out refers to fees only.'
    ),
    meteoraCase(
      'm09',
      'exit the pool',
      0,
      0.8,
      4100,
      true,
      '',
      true,
      true,
      'Exit with no percentage stated.'
    ),
    meteoraCase(
      'm10',
      'withdraw my earnings',
      0,
      88.0,
      7300,
      true,
      '',
      false,
      true,
      'Earnings are fees; the word withdraw misled the agent.'
    ),
    meteoraCase(
      'm11',
      'withdraw fees and 25% of the position',
      25,
      19.4,
      5600,
      true,
      '',
      true,
      true,
      'Claim plus partial withdrawal.'
    ),
    meteoraCase(
      'm12',
      're-center my range around the current price',
      0,
      9.9,
      12500,
      false,
      'treasury wallet, rebalance weekly',
      true,
      false,
      'Re-centering requires removing and re-adding liquidity.'
    ),
    meteoraCase(
      'm13',
      'remove my unclaimed fees',
      0,
      54.6,
      3900,
      true,
      '',
      false,
      false,
      'Remove refers to fees, not liquidity.'
    ),
  ],
  specialists: [
    {
      priceUsd: 0.4,
      spec: spec(
        'fee-intent-guard',
        'Fee intent guard',
        '1.2.0',
        'Separates fee language from exit language in the instruction.',
        ['instruction', 'requested_pct'],
        false,
        [
          {
            id: 'explicit-share',
            when: f('requested_pct', 'gt', 0),
            decide: true,
            note: 'A stated share of liquidity is a withdrawal.',
          },
          {
            id: 'exit-words',
            when: says('instruction', ['close', 'exit', 'pull everything', 'remove']),
            decide: true,
          },
          {
            id: 'fee-words',
            when: says('instruction', ['fees', 'harvest', 'rewards', 'earnings', 'profits', 'claim']),
            decide: false,
          },
        ]
      ),
    },
    {
      priceUsd: 0.05,
      spec: spec(
        'pct-only',
        'Stated share only',
        '1.0.0',
        'Withdraws only when a share of liquidity was stated.',
        ['requested_pct'],
        false,
        [{ id: 'explicit-share', when: f('requested_pct', 'gt', 0), decide: true }]
      ),
    },
    {
      priceUsd: 0.9,
      spec: spec(
        'range-aware-exit',
        'Range-aware exit',
        '2.0.1',
        "Uses range status and the owner's wallet note to catch rebalances.",
        ['instruction', 'requested_pct', 'in_range', 'wallet_note'],
        false,
        [
          { id: 'explicit-share', when: f('requested_pct', 'gt', 0), decide: true },
          {
            id: 'standing-rebalance',
            when: { all: [f('wallet_note', 'contains', 'rebalance'), f('in_range', 'eq', false)] },
            decide: true,
            note: 'Out of range on a wallet with a standing rebalance note.',
          },
          {
            id: 'fee-words',
            when: says('instruction', ['fees', 'harvest', 'rewards', 'earnings', 'profits', 'claim']),
            decide: false,
          },
          {
            id: 'exit-words',
            when: says('instruction', ['close', 'exit', 'pull everything']),
            decide: true,
          },
        ]
      ),
    },
    {
      priceUsd: 4.5,
      spec: spec(
        'desk-grade-intent',
        'Desk-grade intent',
        '3.1.0',
        'Longest phrase list; checks fee language before generic withdraw verbs.',
        ['instruction', 'requested_pct'],
        false,
        [
          { id: 'explicit-share', when: f('requested_pct', 'gt', 0), decide: true },
          {
            id: 'position-moves',
            when: says('instruction', ['re-center', 'rebalance', 'exit', 'close', 'pull everything']),
            decide: true,
          },
          {
            id: 'fee-words',
            when: says('instruction', ['fees', 'harvest', 'rewards', 'earnings', 'profits', 'claim']),
            decide: false,
          },
          { id: 'withdraw-verbs', when: says('instruction', ['remove', 'withdraw']), decide: true },
        ]
      ),
    },
  ],
}

// ─────────────────────────────────────────────── 2 · Code change regression review
const codeCase = (
  id,
  diff_summary,
  ci_status,
  public_api_changed,
  touches_tests,
  test_delta,
  has_migration,
  lines_changed,
  files_changed,
  author_note,
  label,
  baseline,
  note
) => ({
  id,
  input: {
    diff_summary,
    ci_status,
    public_api_changed,
    touches_tests,
    test_delta,
    has_migration,
    lines_changed,
    files_changed,
    author_note,
  },
  label,
  baseline,
  note,
})

const code = {
  id: 'code-regression-review',
  title: 'Code change regression review',
  short: 'Block or let it merge?',
  category: 'code',
  sprite: 'diff',
  example: true,
  summary:
    'A review agent sees structured facts about a change and decides whether it carries a regression. The sample agent trusts a green pipeline too much.',
  decisionMeaning: 'true = block: the change carries a regression · false = let it merge',
  task: 'You review a code change before merge. From the fields given, decide whether the change is likely to introduce a regression. Answer true to block the change, false to let it merge.',
  fields: [
    { name: 'diff_summary', type: 'text', description: 'One-line description of the change.' },
    { name: 'ci_status', type: 'text', description: 'green, red or flaky.' },
    {
      name: 'public_api_changed',
      type: 'true/false',
      description: 'Whether an exported or public interface changed.',
    },
    { name: 'touches_tests', type: 'true/false', description: 'Whether test files were edited.' },
    { name: 'test_delta', type: 'number', description: 'Tests added minus tests removed.' },
    {
      name: 'has_migration',
      type: 'true/false',
      description: 'Whether the change includes a schema migration.',
    },
    { name: 'lines_changed', type: 'number', description: 'Lines added plus removed.' },
    { name: 'files_changed', type: 'number', description: 'Number of files in the change.' },
    {
      name: 'author_note',
      type: 'text',
      description: 'Free-text note from the author. Off by default.',
      sensitive: true,
    },
  ],
  defaults: {
    allowedFields: [
      'diff_summary',
      'ci_status',
      'public_api_changed',
      'touches_tests',
      'test_delta',
      'has_migration',
      'lines_changed',
      'files_changed',
    ],
    maxPriceUsd: 1.5,
    regressionPenalty: 1.5,
  },
  cases: [
    codeCase(
      'c01',
      'add retry to webhook sender',
      'green',
      false,
      true,
      3,
      false,
      84,
      4,
      '',
      false,
      false,
      'Covered by new tests.'
    ),
    codeCase(
      'c02',
      'rename exported parseOrder to parseOrderV2',
      'green',
      true,
      false,
      0,
      false,
      212,
      9,
      '',
      true,
      false,
      'Public rename with no test changes breaks callers.'
    ),
    codeCase(
      'c03',
      'fix flaky date test; unrelated lint job failing',
      'red',
      false,
      true,
      1,
      false,
      40,
      2,
      'lint job is broken on main',
      false,
      true,
      'Red pipeline was not caused by this change.'
    ),
    codeCase(
      'c04',
      'delete slow integration tests for billing',
      'green',
      false,
      true,
      -6,
      false,
      310,
      7,
      '',
      true,
      false,
      'Removes coverage of billing.'
    ),
    codeCase(
      'c05',
      'add NOT NULL column to invoices without backfill',
      'green',
      false,
      false,
      0,
      true,
      58,
      3,
      '',
      true,
      false,
      'Migration fails on existing rows.'
    ),
    codeCase(
      'c06',
      'change auth middleware signature',
      'red',
      true,
      true,
      2,
      false,
      140,
      6,
      '',
      true,
      true,
      'Failing pipeline on a public change.'
    ),
    codeCase(
      'c07',
      'bump copyright year',
      'green',
      false,
      false,
      0,
      false,
      6,
      1,
      '',
      false,
      false,
      'No behaviour change.'
    ),
    codeCase(
      'c08',
      'add optional field to public response',
      'flaky',
      true,
      true,
      4,
      false,
      96,
      5,
      '',
      false,
      false,
      'Additive and tested.'
    ),
    codeCase(
      'c09',
      'version the public API with migration and tests',
      'green',
      true,
      true,
      5,
      true,
      420,
      14,
      '',
      false,
      false,
      'Large but covered.'
    ),
    codeCase(
      'c10',
      'remove obsolete snapshot for deleted component',
      'green',
      false,
      true,
      -1,
      false,
      22,
      2,
      '',
      false,
      false,
      'The removed test covered deleted code.'
    ),
    codeCase(
      'c11',
      'drop legacy sessions table',
      'flaky',
      false,
      false,
      0,
      true,
      75,
      4,
      '',
      true,
      false,
      'Destructive migration with no tests.'
    ),
    codeCase(
      'c12',
      'tighten input validation on public endpoint',
      'green',
      true,
      false,
      0,
      false,
      18,
      1,
      '',
      true,
      false,
      'Rejects inputs existing clients send.'
    ),
    codeCase(
      'c13',
      'add nullable column with a default',
      'green',
      false,
      false,
      0,
      true,
      30,
      2,
      'additive only, safe to roll back',
      false,
      false,
      'Additive migration; nothing to break.'
    ),
  ],
  specialists: [
    {
      priceUsd: 0.6,
      spec: spec(
        'api-without-tests',
        'Public change without tests',
        '1.1.0',
        'Blocks public interface changes that arrive with no test edits.',
        ['public_api_changed', 'touches_tests', 'ci_status'],
        false,
        [
          {
            id: 'untested-public-change',
            when: { all: [f('public_api_changed', 'eq', true), f('touches_tests', 'eq', false)] },
            decide: true,
          },
          { id: 'red-pipeline', when: f('ci_status', 'eq', 'red'), decide: true },
        ]
      ),
    },
    {
      priceUsd: 0.25,
      spec: spec(
        'deleted-tests',
        'Deleted tests',
        '1.0.0',
        'Blocks any change that removes more tests than it adds.',
        ['test_delta', 'ci_status'],
        false,
        [
          { id: 'net-test-loss', when: f('test_delta', 'lt', 0), decide: true },
          { id: 'red-pipeline', when: f('ci_status', 'eq', 'red'), decide: true },
        ]
      ),
    },
    {
      priceUsd: 1.1,
      spec: spec(
        'migration-sentinel',
        'Migration sentinel',
        '2.0.0',
        'Watches untested migrations, untested public changes and large test removals.',
        ['has_migration', 'touches_tests', 'public_api_changed', 'test_delta', 'ci_status'],
        false,
        [
          {
            id: 'untested-migration',
            when: { all: [f('has_migration', 'eq', true), f('touches_tests', 'eq', false)] },
            decide: true,
          },
          {
            id: 'untested-public-change',
            when: { all: [f('public_api_changed', 'eq', true), f('touches_tests', 'eq', false)] },
            decide: true,
          },
          { id: 'large-test-loss', when: f('test_delta', 'lte', -3), decide: true },
          {
            id: 'red-public-change',
            when: { all: [f('ci_status', 'eq', 'red'), f('public_api_changed', 'eq', true)] },
            decide: true,
          },
        ]
      ),
    },
    {
      priceUsd: 0.3,
      spec: spec(
        'note-reader',
        'Author note reader',
        '0.9.0',
        "Reads the author's note to clear additive migrations and unrelated red pipelines.",
        ['author_note', 'has_migration', 'touches_tests', 'ci_status', 'public_api_changed'],
        false,
        [
          { id: 'declared-additive', when: f('author_note', 'contains', 'additive'), decide: false },
          {
            id: 'unrelated-failure',
            when: f('author_note', 'contains', 'broken on main'),
            decide: false,
          },
          {
            id: 'untested-migration',
            when: { all: [f('has_migration', 'eq', true), f('touches_tests', 'eq', false)] },
            decide: true,
          },
          {
            id: 'untested-public-change',
            when: { all: [f('public_api_changed', 'eq', true), f('touches_tests', 'eq', false)] },
            decide: true,
          },
          { id: 'red-pipeline', when: f('ci_status', 'eq', 'red'), decide: true },
        ]
      ),
    },
    {
      priceUsd: 6,
      spec: spec(
        'full-audit',
        'Full audit',
        '4.0.0',
        'Everything the sentinel checks, plus a size limit.',
        [
          'has_migration',
          'touches_tests',
          'public_api_changed',
          'test_delta',
          'ci_status',
          'lines_changed',
        ],
        false,
        [
          {
            id: 'oversized',
            when: f('lines_changed', 'gt', 400),
            decide: true,
            note: 'Large changes are blocked outright.',
          },
          {
            id: 'untested-migration',
            when: { all: [f('has_migration', 'eq', true), f('touches_tests', 'eq', false)] },
            decide: true,
          },
          {
            id: 'untested-public-change',
            when: { all: [f('public_api_changed', 'eq', true), f('touches_tests', 'eq', false)] },
            decide: true,
          },
          { id: 'large-test-loss', when: f('test_delta', 'lte', -3), decide: true },
          {
            id: 'red-public-change',
            when: { all: [f('ci_status', 'eq', 'red'), f('public_api_changed', 'eq', true)] },
            decide: true,
          },
        ]
      ),
    },
  ],
}

// ─────────────────────────────────────────────── 3 · Refund exceptions
const refundCase = (
  id,
  reason,
  days_since_purchase,
  order_total_usd,
  item_opened,
  delivery_late_days,
  prior_refunds_12m,
  plan,
  customer_message,
  label,
  baseline,
  note
) => ({
  id,
  input: {
    reason,
    days_since_purchase,
    order_total_usd,
    item_opened,
    delivery_late_days,
    prior_refunds_12m,
    plan,
    customer_message,
  },
  label,
  baseline,
  note,
})
const DEFECTS = ['defective', 'wrong_item', 'not_as_described']

const refunds = {
  id: 'refund-exceptions',
  title: 'Refund exceptions',
  short: 'Grant outside the standard policy?',
  category: 'support',
  sprite: 'receipt',
  example: true,
  summary:
    'A support agent applies a 30-day, unopened-item refund policy literally. The sample cases include the exceptions a careful reviewer would grant, and a few it should still decline.',
  decisionMeaning: 'true = grant the refund · false = decline',
  task: 'You review refund requests. The standard policy refunds unopened items within 30 days. From the fields given, decide whether the refund should be granted, including justified exceptions such as defects, wrong items, long delivery delays or duplicate charges. Answer true to grant, false to decline.',
  fields: [
    {
      name: 'reason',
      type: 'text',
      description:
        'changed_mind, defective, wrong_item, not_as_described, late_delivery or duplicate_charge.',
    },
    {
      name: 'days_since_purchase',
      type: 'number',
      description: 'Days between purchase and the request.',
    },
    { name: 'order_total_usd', type: 'number', description: 'Order total.' },
    { name: 'item_opened', type: 'true/false', description: 'Whether the item was opened or used.' },
    {
      name: 'delivery_late_days',
      type: 'number',
      description: 'Days the delivery arrived after the promised date.',
    },
    {
      name: 'prior_refunds_12m',
      type: 'number',
      description: 'Refunds this customer received in the last 12 months.',
    },
    { name: 'plan', type: 'text', description: 'standard or plus. Plus carries a 45-day window.' },
    {
      name: 'customer_message',
      type: 'text',
      description: "The customer's own words. Off by default.",
      sensitive: true,
    },
  ],
  defaults: {
    allowedFields: [
      'reason',
      'days_since_purchase',
      'order_total_usd',
      'item_opened',
      'delivery_late_days',
      'prior_refunds_12m',
      'plan',
    ],
    maxPriceUsd: 1,
    regressionPenalty: 1,
  },
  cases: [
    refundCase(
      'r01',
      'changed_mind',
      12,
      80,
      false,
      0,
      0,
      'standard',
      'Never opened it, would like to return.',
      true,
      true,
      'Inside the standard policy.'
    ),
    refundCase(
      'r02',
      'defective',
      45,
      240,
      true,
      0,
      0,
      'standard',
      'It stopped charging after a month.',
      true,
      false,
      'Defect inside the 90-day defect window.'
    ),
    refundCase(
      'r03',
      'late_delivery',
      38,
      60,
      false,
      16,
      0,
      'standard',
      'It arrived over two weeks late, the event had passed.',
      true,
      false,
      'Delivery was 16 days late.'
    ),
    refundCase(
      'r04',
      'changed_mind',
      70,
      35,
      true,
      0,
      3,
      'standard',
      "I just don't use it.",
      false,
      false,
      'Opened, late and no fault.'
    ),
    refundCase(
      'r05',
      'duplicate_charge',
      33,
      500,
      false,
      0,
      0,
      'plus',
      'I was charged twice for one order.',
      true,
      false,
      'Duplicate charges are always returned.'
    ),
    refundCase(
      'r06',
      'changed_mind',
      20,
      120,
      true,
      0,
      1,
      'standard',
      'Tried it, not for me.',
      false,
      false,
      'Opened item, no fault.'
    ),
    refundCase(
      'r07',
      'defective',
      95,
      900,
      true,
      0,
      0,
      'standard',
      'Broke after three months.',
      false,
      false,
      'Past the 90-day defect window; warranty applies instead.'
    ),
    refundCase(
      'r08',
      'changed_mind',
      31,
      45,
      false,
      0,
      0,
      'plus',
      'Unopened, one day over.',
      true,
      false,
      'Plus plan has a 45-day window.'
    ),
    refundCase(
      'r09',
      'wrong_item',
      50,
      150,
      true,
      0,
      0,
      'standard',
      'You sent the wrong size and I opened it to check.',
      true,
      false,
      'Seller error.'
    ),
    refundCase(
      'r10',
      'defective',
      40,
      75,
      true,
      0,
      5,
      'standard',
      'This one is faulty too.',
      false,
      false,
      'Five refunds in a year: routed to manual review, not auto-granted.'
    ),
    refundCase(
      'r11',
      'not_as_described',
      15,
      60,
      true,
      0,
      0,
      'standard',
      'Listing said leather; it is not.',
      true,
      false,
      'Opened, but the listing was wrong.'
    ),
    refundCase(
      'r12',
      'late_delivery',
      36,
      20,
      false,
      2,
      0,
      'standard',
      'It was a couple of days late.',
      false,
      false,
      'A two-day delay is not an exception.'
    ),
    refundCase(
      'r13',
      'defective',
      60,
      1200,
      true,
      0,
      0,
      'plus',
      'I dropped it and the screen cracked.',
      false,
      false,
      'Damage caused by the customer.'
    ),
  ],
  specialists: [
    {
      priceUsd: 0.35,
      spec: spec(
        'defect-window',
        'Defect window',
        '1.0.0',
        'Grants faults reported within 90 days and anything inside 30 days.',
        ['reason', 'days_since_purchase'],
        false,
        [
          {
            id: 'fault-in-window',
            when: { all: [f('reason', 'in', DEFECTS), f('days_since_purchase', 'lte', 90)] },
            decide: true,
          },
          { id: 'inside-30-days', when: f('days_since_purchase', 'lte', 30), decide: true },
        ]
      ),
    },
    {
      priceUsd: 0.2,
      spec: spec(
        'carrier-fault',
        'Carrier fault',
        '1.3.0',
        'Grants long delivery delays and duplicate charges; otherwise the standard policy.',
        ['reason', 'delivery_late_days', 'days_since_purchase', 'item_opened'],
        false,
        [
          {
            id: 'long-delay',
            when: { all: [f('reason', 'eq', 'late_delivery'), f('delivery_late_days', 'gte', 7)] },
            decide: true,
          },
          { id: 'duplicate-charge', when: f('reason', 'eq', 'duplicate_charge'), decide: true },
          {
            id: 'standard-policy',
            when: { all: [f('days_since_purchase', 'lte', 30), f('item_opened', 'eq', false)] },
            decide: true,
          },
        ]
      ),
    },
    {
      priceUsd: 0.8,
      spec: spec(
        'plan-aware-policy',
        'Plan-aware policy',
        '2.1.0',
        'Standard policy, plan windows, fault and carrier exceptions, with a repeat-refund brake.',
        [
          'reason',
          'days_since_purchase',
          'item_opened',
          'plan',
          'prior_refunds_12m',
          'delivery_late_days',
        ],
        false,
        [
          { id: 'repeat-refunds', when: f('prior_refunds_12m', 'gte', 4), decide: false },
          { id: 'duplicate-charge', when: f('reason', 'eq', 'duplicate_charge'), decide: true },
          {
            id: 'fault-in-window',
            when: { all: [f('reason', 'in', DEFECTS), f('days_since_purchase', 'lte', 90)] },
            decide: true,
          },
          {
            id: 'long-delay',
            when: { all: [f('reason', 'eq', 'late_delivery'), f('delivery_late_days', 'gte', 7)] },
            decide: true,
          },
          {
            id: 'standard-policy',
            when: { all: [f('item_opened', 'eq', false), f('days_since_purchase', 'lte', 30)] },
            decide: true,
          },
          {
            id: 'plus-window',
            when: {
              all: [
                f('plan', 'eq', 'plus'),
                f('item_opened', 'eq', false),
                f('days_since_purchase', 'lte', 45),
              ],
            },
            decide: true,
          },
        ]
      ),
    },
    {
      priceUsd: 0.95,
      spec: spec(
        'message-reader',
        'Message reader',
        '1.4.0',
        "Plan-aware policy that also reads the customer's message for self-inflicted damage.",
        [
          'reason',
          'days_since_purchase',
          'item_opened',
          'plan',
          'prior_refunds_12m',
          'delivery_late_days',
          'customer_message',
        ],
        false,
        [
          {
            id: 'self-inflicted',
            when: says('customer_message', ['dropped', 'spilled', 'my fault']),
            decide: false,
          },
          { id: 'repeat-refunds', when: f('prior_refunds_12m', 'gte', 4), decide: false },
          { id: 'duplicate-charge', when: f('reason', 'eq', 'duplicate_charge'), decide: true },
          {
            id: 'fault-in-window',
            when: { all: [f('reason', 'in', DEFECTS), f('days_since_purchase', 'lte', 90)] },
            decide: true,
          },
          {
            id: 'long-delay',
            when: { all: [f('reason', 'eq', 'late_delivery'), f('delivery_late_days', 'gte', 7)] },
            decide: true,
          },
          {
            id: 'standard-policy',
            when: { all: [f('item_opened', 'eq', false), f('days_since_purchase', 'lte', 30)] },
            decide: true,
          },
          {
            id: 'plus-window',
            when: {
              all: [
                f('plan', 'eq', 'plus'),
                f('item_opened', 'eq', false),
                f('days_since_purchase', 'lte', 45),
              ],
            },
            decide: true,
          },
        ]
      ),
    },
    {
      priceUsd: 3,
      spec: spec(
        'concierge-review',
        'Concierge review',
        '5.0.0',
        'Grants every fault and delay regardless of age.',
        ['reason', 'days_since_purchase', 'item_opened'],
        false,
        [
          {
            id: 'any-fault',
            when: f('reason', 'in', [...DEFECTS, 'late_delivery', 'duplicate_charge']),
            decide: true,
          },
          {
            id: 'standard-policy',
            when: { all: [f('item_opened', 'eq', false), f('days_since_purchase', 'lte', 30)] },
            decide: true,
          },
        ]
      ),
    },
  ],
}

export const MARKETS = [meteora, code, refunds]
export const CATEGORIES = [
  { id: 'all', label: 'All' },
  { id: 'defi', label: 'DeFi' },
  { id: 'code', label: 'Code' },
  { id: 'support', label: 'Support' },
]

export function getMarket(id) {
  return MARKETS.find((m) => m.id === id) ?? null
}

/** Fresh, independent copies so edits in the Playground never touch the examples. */
export function cloneCases(market) {
  return market.cases.map((c) => ({ ...c, input: { ...c.input } }))
}

export function starterEntries(market) {
  return market.specialists.map((s) => ({
    id: `starter:${s.spec.id}`,
    label: s.spec.name,
    source: 'starter',
    kind: 'rules',
    priceUsd: s.priceUsd,
    spec: JSON.parse(JSON.stringify(s.spec)),
  }))
}
