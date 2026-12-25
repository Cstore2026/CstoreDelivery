// Pure calculations — global tariff and independent branch overrides.
export const DEFAULT_CUMULATIVE = [
  { from: 0, to: 5, type: 'base', price: 35 },
  { from: 5, to: 10, type: 'rate', rate: 7 },
  { from: 10, to: null, type: 'rate', rate: 8 }
];

export const DEFAULT_MINIMUM_TIERS = [
  { from: 0, to: 3.5, type: 'base', price: 35 },
  { from: 3.5, to: null, type: 'rate', rate: 10 }
];

export function pricingForBranch(globalConfig, overrides, branchId) {
  return Object.hasOwn(overrides ?? {}, branchId) ? normalizePricing(overrides[branchId]) : globalConfig;
}

function finiteNonNegative(n) {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0;
}

export function normalizePricing(data = {}) {
  data = data ?? {};
  const previousMinimum = data.minimumCharge;
  const minimumTiers = previousMinimum ? [
    {from:0,to:previousMinimum.minimumKm,type:'base',price:previousMinimum.basePrice},
    {from:previousMinimum.minimumKm,to:null,type:'rate',rate:previousMinimum.extraRate}
  ] : DEFAULT_MINIMUM_TIERS;
  const legacy = [
    { from: 0, to: Number(data.tier1_km ?? 5), type: 'base', price: Number(data.tier1_cost ?? 35) },
    { from: Number(data.tier1_km ?? 5), to: Number(data.tier2_km ?? 10), type: 'rate', rate: Number(data.tier2_rate ?? 7) },
    { from: Number(data.tier2_km ?? 10), to: null, type: 'rate', rate: Number(data.tier3_rate ?? 8) }
  ];
  return {
    activeMode: ['perKmTier', 'minimumCharge'].includes(data.activeMode) ? data.activeMode : 'cumulative',
    cumulativeTiers: Array.isArray(data.cumulativeTiers) ? structuredClone(data.cumulativeTiers) : legacy,
    perKmTiers: Array.isArray(data.perKmTiers) ? structuredClone(data.perKmTiers) : [],
    minimumTiers: structuredClone(data.minimumTiers ?? minimumTiers),
    minimumRounding: data.minimumRounding ?? previousMinimum?.rounding ?? 'exact'
  };
}

export function validatePricing(config) {
  if (!config || !['cumulative', 'perKmTier', 'minimumCharge'].includes(config.activeMode)) return 'نوع التسعير غير صحيح.';
  if (!['exact','ceilExtra'].includes(config.minimumRounding ?? 'exact')) return 'طريقة تقريب الحد الأدنى غير صحيحة.';
  const a = config.cumulativeTiers;
  const b = config.perKmTiers;
  if (!Array.isArray(a) || a.length < 1) return 'لازم أول شريحة تراكمي تكون موجودة.';
  if (!Array.isArray(b)) return 'شرائح سعر الكيلو غير صحيحة.';
  if (b.length === 0 && config.activeMode === 'perKmTier') return 'لازم تضيف شرائح سعر الكيلو قبل تفعيل النظام.';
  const eq = (x, y) => Math.abs(x - y) < 0.0000001;
  for (const [tiers, label] of [[a,'التراكمي'],[config.minimumTiers ?? DEFAULT_MINIMUM_TIERS,'الحد الأدنى']]) {
    if (!Array.isArray(tiers) || !tiers.length) return `أضف أول شريحة ${label}.`;
    for (let i = 0; i < tiers.length; i++) {
      const tier = tiers[i];
      const prev = tiers[i - 1];
      if (!tier || !finiteNonNegative(tier.from) || (i && prev.to === null) || !eq(tier.from, i ? prev.to : 0)) return `شرائح ${label} لازم تبدأ من صفر وتكون متصلة.`;
      if (tier.to !== null && (!finiteNonNegative(tier.to) || tier.to <= tier.from)) return `نهاية شريحة ${label} لازم تكون أكبر من بدايتها.`;
      if (tier.to === null && i !== tiers.length - 1) return 'الشريحة المفتوحة لازم تكون الأخيرة.';
      if (i === 0) {
        if (tier.type !== 'base' || tier.to === null || !finiteNonNegative(tier.price)) return `أول شريحة ${label} لازم تكون مبلغ ثابت حتى مسافة محددة.`;
      } else if (tier.type !== 'rate' || !finiteNonNegative(tier.rate)) return `راجع سعر الكيلو في شرائح ${label}.`;
    }
  }
  for (let i = 0; i < b.length; i++) {
    const tier = b[i];
    const prev = b[i - 1];
    if (!finiteNonNegative(tier.from) || !eq(tier.from, i ? prev.to : 0) || !finiteNonNegative(tier.to) || tier.to <= tier.from || !finiteNonNegative(tier.rate)) {
      return 'شرائح سعر الكيلو لازم تكون متصلة، ببداية ونهاية وسعر صالح لكل شريحة.';
    }
  }
  return null;
}

// Existing modes ceil the whole road distance. Minimum-charge mode uses its own rounding rule.
export function calculateDeliveryCost(distanceKm, config) {
  if (typeof distanceKm !== 'number' || !Number.isFinite(distanceKm) || distanceKm < 0) return null;
  let km = Math.ceil(distanceKm - 1e-9);
  const roundCurrency = n => Math.round((n + Number.EPSILON) / 5) * 5; // nearest 5 EGP, same rule as the website (Magento Pricing.php)
  if (config.activeMode === 'minimumCharge') {
    const first = (config.minimumTiers ?? DEFAULT_MINIMUM_TIERS)[0];
    if (!first) return null;
    const extra = Math.max(0, distanceKm - first.to);
    km = config.minimumRounding === 'ceilExtra' && extra > 0
      ? first.to + Math.ceil(Math.max(0, extra - 1e-9)) : distanceKm;
  }
  if (config.activeMode === 'perKmTier') {
    const tier = config.perKmTiers.find(t => km <= t.to && km > t.from || (km === 0 && t.from === 0));
    if (!tier) return { billableKm: km, price: null, outside: true };
    return { billableKm: km, price: roundCurrency(km * tier.rate), outside: false };
  }
  const tiers = config.activeMode === 'minimumCharge' ? (config.minimumTiers ?? DEFAULT_MINIMUM_TIERS) : config.cumulativeTiers;
  if (!tiers?.length) return null;
  let price = tiers[0].price;
  if (km <= tiers[0].to) return { billableKm: km, price: roundCurrency(price), outside: false };
  for (let i = 1; i < tiers.length; i++) {
    const tier = tiers[i];
    const until = tier.to === null ? km : Math.min(km, tier.to);
    if (until > tier.from) price += (until - tier.from) * tier.rate;
    if (tier.to === null || km <= tier.to) return { billableKm: km, price: roundCurrency(price), outside: false };
  }
  return { billableKm: km, price: null, outside: true };
}
