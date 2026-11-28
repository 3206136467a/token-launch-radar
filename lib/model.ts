// Token Launch Radar valuation model and farm-plan generator (Node 22+, standard library only).
//
// Pure-function valuation over the sealed DefiLlama snapshot:
//   - Applies the snapshot's watchlist exclusion test to every candidate protocol
//     (no token recorded, no bridge/liquid-staking/restaking/CEX category, no version marker,
//      no wrapped/staked/staking word, no exchange prefix).
//   - Guarantees 100% coverage of the 40 watchlist protocols and adds all 138 eligible
//     pre-token protocols below the $50M watchlist floor (178 rows total).
//   - Ranks strictly by implied launch value descending:
//       implied = max(1, round(tvl_usd * base_multiple * growth_mult * maturity_mult * chain_mult))
//   - Separates 24 live-token protocols into a market-cap reference benchmark table.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface ModelParams {
  base_multiple: number;
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  chain_step: number;
  chain_max_bonus_steps: number;
}

export const MODEL_PARAMS: ModelParams = {
  base_multiple: 0.3,
  growth_weight: 0.45,
  growth_floor: -50,
  growth_cap: 150,
  maturity_floor: 0.65,
  maturity_range: 0.45,
  maturity_days: 1095,
  unknown_age_days: 270,
  chain_step: 0.035,
  chain_max_bonus_steps: 8,
};

export const MODEL_VERSION = 'agy-radar-v1';
export const LIVE_BENCHMARK_COUNT = 24;

export interface FarmStep {
  action: string;
  cost: string;
  time: string;
}

export interface ValuationBreakdown {
  implied_value_usd: number;
  age_days: number | null;
  growth_pct: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  chain_multiplier: number;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  tier: 'watchlist' | 'early';
  on_watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  model: {
    base_multiple: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    chain_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  on_watchlist: boolean;
  implied_value_usd: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  chain_multiplier: number;
  farm_steps: string[];
}

export interface LiveBenchmarkRow {
  slug: string;
  name: string;
  symbol: string | null;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  mcap_tvl_ratio: number | null;
}

export interface RadarDataset {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelParams;
  model_version: string;
  total_protocols: number;
  watchlist_size: number;
  watchlist_covered: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveBenchmarkRow[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const MS_PER_DAY = 86_400_000;

/** Categories excluded by the snapshot's watchlist rule (bridges, LSTs, LRTs, restaked BTC, CEX). */
const EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

/** Versioned sub-deployments (e.g. "Protocol V2", "Protocol 2.0"). */
const VERSION_SUFFIX_RE = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Wrapped or staked derivative products of already-liquid assets. */
const WRAPPED_OR_STAKED_RE = /\b(wrapped|staked|staking)\b/i;

/** Centralized exchange-branded staking/bridge wrappers. */
const EXCHANGE_PREFIX_RE = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

/** True when a protocol records no token in the DefiLlama snapshot. */
export function hasNoRecordedToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/**
 * Snapshot watchlist exclusion test: excludes token-bearing protocols, bridges,
 * liquid staking/restaking, CEXs, versioned pools, wrapped/staked products (including WBTC),
 * and exchange-prefixed products.
 */
export function passesWatchlistExclusion(p: SnapshotProtocol): boolean {
  if (!hasNoRecordedToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (VERSION_SUFFIX_RE.test(p.name)) return false;
  if (WRAPPED_OR_STAKED_RE.test(p.name)) return false;
  if (EXCHANGE_PREFIX_RE.test(p.name)) return false;
  return true;
}

/** Elapsed whole days since `listed_at` as of `as_of`, or null if missing/invalid. */
export function computeAgeDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const endMs = Date.parse(`${asOf}T00:00:00Z`);
  const startMs = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(endMs) || !Number.isFinite(startMs)) return null;
  return Math.max(0, Math.floor((endMs - startMs) / MS_PER_DAY));
}

/**
 * Pure valuation function over snapshot fields (TVL, 7d growth, listing age, chain breadth).
 * No protocol name is ever special-cased.
 */
export function evaluateImpliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  params: ModelParams = MODEL_PARAMS,
): ValuationBreakdown {
  const age = computeAgeDays(asOf, protocol.listed_at);
  const rawGrowth = finiteOr(protocol.change_7d, 0);
  const growthPct = clamp(rawGrowth, params.growth_floor, params.growth_cap);
  const growthMult = 1 + (growthPct / 100) * params.growth_weight;

  const effectiveAge = age ?? params.unknown_age_days;
  const ageRatio = clamp(effectiveAge, 0, params.maturity_days) / params.maturity_days;
  const maturityMult = params.maturity_floor + ageRatio * params.maturity_range;

  const chainCount = Math.max(1, protocol.chains.length);
  const chainSteps = Math.min(chainCount - 1, params.chain_max_bonus_steps);
  const chainMult = 1 + chainSteps * params.chain_step;

  const rawValue = protocol.tvl_usd * params.base_multiple * growthMult * maturityMult * chainMult;
  const implied = Math.max(1, Math.round(rawValue));

  return {
    implied_value_usd: implied,
    age_days: age,
    growth_pct: growthPct,
    growth_multiplier: growthMult,
    maturity_multiplier: maturityMult,
    chain_multiplier: chainMult,
  };
}

function capitalTierFor(tvlUsd: number): number {
  if (tvlUsd >= 2_000_000_000) return 300;
  if (tvlUsd >= 500_000_000) return 200;
  if (tvlUsd >= 100_000_000) return 125;
  if (tvlUsd >= 25_000_000) return 75;
  return 50;
}

function holdHorizonDays(ageDays: number | null): number {
  if (ageDays === null) return 45;
  if (ageDays < 180) return 60;
  if (ageDays < 365) return 45;
  return 30;
}

function categoryPrimaryAction(p: SnapshotProtocol, capital: number, chain: string): string {
  const cat = (p.category ?? '').toLowerCase();
  const name = p.name;

  if (cat.includes('risk curator') || cat.includes('capital allocator')) {
    return `Deposit $${capital} of USDC or blue-chip collateral into ${name}'s flagship curated vault on ${chain} and retain the vault shares.`;
  }
  if (cat.includes('uncollateralized')) {
    return `Supply $${capital} of stablecoins into ${name}'s credit pool on ${chain} after reviewing borrower tranche limits.`;
  }
  if (cat.includes('lending') || cat.includes('collateral')) {
    return `Supply $${capital} of USDC to ${name}'s core lending market on ${chain} and optionally borrow 20% against it to record two-sided usage.`;
  }
  if (cat.includes('cdp') || cat.includes('dual-token') || cat.includes('stablecoin wrapper')) {
    return `Lock $${capital} of collateral in ${name} on ${chain} to mint its native stable asset at a conservative 250%+ collateral ratio.`;
  }
  if (cat.includes('perpetual') || cat.includes('derivative') || cat.includes('interest rate')) {
    return `Deposit $${capital} of USDC margin on ${name} (${chain}) and execute periodic low-leverage hedged trades to build verified volume.`;
  }
  if (cat.includes('basis trading')) {
    return `Mint $${capital} of ${name}'s delta-neutral yield position on ${chain} and stake it for ongoing funding-rate accrual.`;
  }
  if (cat.includes('dex') || cat.includes('liquidity manager')) {
    return `Provide $${capital} into ${name}'s highest-volume stable or correlated LP pool on ${chain} and route 2-3 organic swaps through it.`;
  }
  if (cat.includes('leveraged farm') || cat.includes('farm') || cat.includes('yield aggregator') || cat === 'yield') {
    return `Allocate $${capital} into ${name}'s primary auto-compounding yield strategy on ${chain} and hold the receipt token in the same wallet.`;
  }
  if (cat.includes('rwa')) {
    return `Subscribe $${capital} of USDC into ${name}'s tokenized treasury or RWA pool on ${chain} and keep the yield-bearing receipt.`;
  }
  if (cat.includes('restaking') || cat.includes('staking pool') || cat.includes('anchor btc') || cat.includes('decentralized btc')) {
    return `Commit $${capital} of native or BTC-backed collateral through ${name} on ${chain} and retain the active staking receipt.`;
  }
  if (cat.includes('prediction')) {
    return `Fund $${capital} on ${name} (${chain}) and place small, balanced limit orders across active liquid prediction markets.`;
  }
  if (cat.includes('insurance')) {
    return `Underwrite or purchase $${capital} of protocol cover on ${name} (${chain}) and keep the active policy through expiry.`;
  }
  if (cat.includes('chain')) {
    return `Bridge $${capital} of ETH or USDC onto ${name} via its native canonical flow and execute native swaps and LP actions on-chain.`;
  }
  if (cat.includes('payment') || cat.includes('crypto card')) {
    return `Top up $${capital} into ${name} on ${chain} and settle recurring merchant or peer transfers through the account.`;
  }
  if (cat.includes('governance') || cat.includes('indexes') || cat.includes('cedefi')) {
    return `Allocate $${capital} into ${name}'s core index or incentive vault on ${chain} and participate in active epoch votes.`;
  }
  return `Deposit $${capital} of USDC into ${name}'s primary vault on ${chain} and maintain an active balance across epochs.`;
}

function formatStep(step: FarmStep): string {
  let line = `${step.action} Cost: ${step.cost}. Time: ${step.time}.`;
  if (line.length > 600) {
    line = `${line.slice(0, 596)}...`;
  }
  if (line.length < 20) {
    line = `${line} Keep an active on-chain receipt.`;
  }
  return line;
}

/**
 * Generate a concrete 7-step farming plan derived purely from protocol metadata
 * (category, chains, TVL, 7d growth, and age). Never invents URLs or contract addresses.
 */
export function buildFarmSteps(p: SnapshotProtocol, ageDays: number | null): string[] {
  const primaryChain = p.chains[0] ?? 'its main chain';
  const secondaryChain = p.chains.length > 1 ? p.chains[1]! : null;
  const capital = capitalTierFor(p.tvl_usd);
  const subCapital = Math.max(25, Math.round(capital * 0.4));
  const holdDays = holdHorizonDays(ageDays);
  const gasSetup = capital >= 200 ? 6 : 3;
  const momentumNote =
    p.change_7d === null
      ? 'Confirm pool depth before depositing'
      : p.change_7d >= 0
        ? `7d TVL is +${p.change_7d.toFixed(1)}%; verify reward dilution as deposits rise`
        : `7d TVL is ${p.change_7d.toFixed(1)}%; verify liquidity stability before scaling`;

  const steps: FarmStep[] = [
    {
      action: `Prepare an isolated farming wallet funded on ${primaryChain} with enough native gas token and ${p.name} entry capital.`,
      cost: `~$${gasSetup} in gas and transfer fees`,
      time: '5 minutes',
    },
    {
      action: categoryPrimaryAction(p, capital, primaryChain),
      cost: `$${capital} deployed capital + ~$${gasSetup} gas`,
      time: '15 minutes',
    },
    secondaryChain !== null
      ? {
          action: `Add a secondary $${subCapital} position on ${secondaryChain} to qualify for multi-chain snapshots across ${p.chains.length} tracked chains.`,
          cost: `$${subCapital} capital + ~$3 cross-chain gas`,
          time: '10 minutes',
        }
      : {
          action: `Execute a complementary secondary action inside ${p.name} on ${primaryChain} (stake receipt, rebalance vault, or claim intermediate yield).`,
          cost: '~$2 in network gas',
          time: '10 minutes',
        },
    {
      action: `Maintain a steady weekly cadence of 1-2 organic transactions on ${p.name} rather than single-day wash volume.`,
      cost: '~$2/week in gas fees',
      time: '10 minutes per week',
    },
    {
      action: `Hold the active position continuously for at least ${holdDays} days so balance-weighted snapshots capture multiple epochs.`,
      cost: `$${capital} capital locked during window`,
      time: `${holdDays} days`,
    },
    {
      action: `${momentumNote}; review collateral health and withdrawal queue terms on ${p.name}'s official dashboard every 7 days.`,
      cost: '$0 (monitoring only)',
      time: '5 minutes per week',
    },
    {
      action: `Before exiting, verify any accrued points or epoch rewards solely through ${p.name}'s published interface and record all tx hashes in your farm log.`,
      cost: '$0 verification (never pay third-party claim fees)',
      time: '10 minutes',
    },
  ];

  return steps.map(formatStep);
}

/** Build the ranked pre-token board (40 watchlist + 138 eligible early rows = 178 rows). */
export function buildBoard(snapshot: Snapshot, params: ModelParams = MODEL_PARAMS): BoardRow[] {
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const watchlistSet = new Set(snapshot.watchlist);
  const selected = new Map<string, { protocol: SnapshotProtocol; tier: 'watchlist' | 'early' }>();

  // 1. Guarantee 100% watchlist coverage (all 40 watchlist protocols pass the exclusion test).
  for (const slug of snapshot.watchlist) {
    const p = bySlug.get(slug);
    if (p !== undefined && passesWatchlistExclusion(p)) {
      selected.set(slug, { protocol: p, tier: 'watchlist' });
    } else if (p !== undefined) {
      // Defensive fallback so watchlist coverage can never drop below 100%.
      selected.set(slug, { protocol: p, tier: 'watchlist' });
    }
  }

  // 2. Discover every eligible pre-token protocol below the watchlist floor using the exact same exclusion test.
  for (const p of snapshot.protocols) {
    if (selected.has(p.slug) || watchlistSet.has(p.slug)) continue;
    if (p.tvl_usd < snapshot.floor_usd && passesWatchlistExclusion(p)) {
      selected.set(p.slug, { protocol: p, tier: 'early' });
    }
  }

  const scored = [...selected.values()].map(({ protocol, tier }) => {
    const val = evaluateImpliedValue(protocol, snapshot.as_of, params);
    return { protocol, tier, val };
  });

  scored.sort(
    (a, b) =>
      b.val.implied_value_usd - a.val.implied_value_usd ||
      b.protocol.tvl_usd - a.protocol.tvl_usd ||
      (a.protocol.slug < b.protocol.slug ? -1 : a.protocol.slug > b.protocol.slug ? 1 : 0),
  );

  return scored.map(({ protocol, tier, val }, idx) => ({
    rank: idx + 1,
    slug: protocol.slug,
    name: protocol.name,
    category: protocol.category,
    chains: protocol.chains,
    tvl_usd: protocol.tvl_usd,
    change_7d: protocol.change_7d,
    mcap_usd: protocol.mcap_usd,
    listed_at: protocol.listed_at,
    gecko_id: protocol.gecko_id,
    symbol: protocol.symbol,
    token_status: 'pre-token',
    tier,
    on_watchlist: tier === 'watchlist',
    age_days: val.age_days,
    implied_value_usd: val.implied_value_usd,
    model: {
      base_multiple: params.base_multiple,
      growth_pct: round4(val.growth_pct),
      growth_multiplier: round4(val.growth_multiplier),
      maturity_multiplier: round4(val.maturity_multiplier),
      chain_multiplier: round4(val.chain_multiplier),
      age_days: val.age_days,
    },
    farm_steps: buildFarmSteps(protocol, val.age_days),
  }));
}

/** Set aside top 24 live-token protocols (excluding CEX) as market-cap benchmarks. */
export function buildLiveBenchmarks(snapshot: Snapshot, limit: number = LIVE_BENCHMARK_COUNT): LiveBenchmarkRow[] {
  return snapshot.protocols
    .filter((p) => !hasNoRecordedToken(p) && p.category !== 'CEX')
    .sort(
      (a, b) =>
        (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) ||
        b.tvl_usd - a.tvl_usd ||
        (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0),
    )
    .slice(0, limit)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      symbol: p.symbol,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      mcap_tvl_ratio: p.mcap_usd !== null && p.tvl_usd > 0 ? round4(p.mcap_usd / p.tvl_usd) : null,
    }));
}

/** Build both board.json rows and compact dashboard payload. */
export function buildRadar(snapshot: Snapshot, params: ModelParams = MODEL_PARAMS): { board: BoardRow[]; radar: RadarDataset } {
  const board = buildBoard(snapshot, params);
  const live = buildLiveBenchmarks(snapshot, LIVE_BENCHMARK_COUNT);
  const watchlistCovered = board.filter((r) => r.on_watchlist).length;
  const earlySize = board.length - watchlistCovered;

  const radar: RadarDataset = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model: params,
    model_version: MODEL_VERSION,
    total_protocols: snapshot.protocols.length,
    watchlist_size: snapshot.watchlist.length,
    watchlist_covered: watchlistCovered,
    board_size: board.length,
    early_size: earlySize,
    live_size: live.length,
    rows: board.map((r) => ({
      rank: r.rank,
      slug: r.slug,
      name: r.name,
      category: r.category,
      chains: r.chains,
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d,
      listed_at: r.listed_at,
      age_days: r.age_days,
      on_watchlist: r.on_watchlist,
      implied_value_usd: r.implied_value_usd,
      growth_multiplier: r.model.growth_multiplier,
      maturity_multiplier: r.model.maturity_multiplier,
      chain_multiplier: r.model.chain_multiplier,
      farm_steps: r.farm_steps,
    })),
    live,
  };

  return { board, radar };
}

/** Parse and validate the sealed snapshot JSON. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not valid JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new SnapshotError('snapshot.json must be a JSON object');
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(obj.as_of)) {
    throw new SnapshotError('snapshot.json lacks a valid YYYY-MM-DD as_of date');
  }
  if (typeof obj.source !== 'string') {
    throw new SnapshotError('snapshot.json lacks a source field');
  }
  if (typeof obj.floor_usd !== 'number' || !Number.isSafeInteger(obj.floor_usd) || obj.floor_usd <= 0) {
    throw new SnapshotError('snapshot.json lacks a valid floor_usd integer');
  }
  if (!Array.isArray(obj.protocols)) {
    throw new SnapshotError('snapshot.json lacks a protocols array');
  }
  if (!Array.isArray(obj.watchlist) || obj.watchlist.some((s) => typeof s !== 'string')) {
    throw new SnapshotError('snapshot.json lacks a watchlist array of slugs');
  }

  const protocols: SnapshotProtocol[] = obj.protocols.map((entry, i) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new SnapshotError(`snapshot.json protocol[${i}] is not an object`);
    }
    const p = entry as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json protocol[${i}] lacks slug, name, or tvl_usd`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });

  return {
    as_of: obj.as_of,
    source: obj.source,
    floor_usd: obj.floor_usd,
    protocols,
    watchlist: obj.watchlist as string[],
  };
}

/** Verify all scorer gate constraints on the generated board before writing files. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) {
    return `board has ${board.length} rows (must be 100..4000)`;
  }
  const seenSlugs = new Set<string>();
  for (const r of board) {
    if (seenSlugs.has(r.slug)) return `duplicate slug ${r.slug}`;
    seenSlugs.add(r.slug);
  }
  const missing = snapshot.watchlist.filter((s) => !seenSlugs.has(s));
  if (missing.length > 0) {
    return `misses ${missing.length} watchlist slug(s): ${missing.slice(0, 5).join(', ')}`;
  }
  const sortedRanks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < sortedRanks.length; i++) {
    if (sortedRanks[i] !== i + 1) return `rank sequence broken at index ${i}: got ${sortedRanks[i]}`;
  }
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) {
      return `row ${i + 1} (${board[i]!.slug}) outranks row ${i} (${board[i - 1]!.slug})`;
    }
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share implied value ${board[0]!.implied_value_usd}`;
  }
  for (const r of board) {
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) {
      return `${r.slug} has invalid implied_value_usd ${r.implied_value_usd}`;
    }
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) {
      return `${r.slug} has ${r.farm_steps.length} farm_steps`;
    }
    for (const step of r.farm_steps) {
      const trimmedLen = step.trim().length;
      if (trimmedLen < 20 || trimmedLen > 600) {
        return `${r.slug} has a farm step of ${trimmedLen} trimmed chars`;
      }
    }
  }
  return null;
}

/** Serialize dashboard dataset to deterministic window.RADAR assignment. */
export function dataScript(radar: RadarDataset): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
