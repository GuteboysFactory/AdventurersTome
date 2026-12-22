function validQuantity(value, allowZero = false) {
  return Number.isSafeInteger(value) && value >= (allowZero ? 0 : 1);
}

export function knownStock(plan) {
  const variants = plan.variantRecords ?? [];
  if (!variants.length || variants.some(row => typeof row.key !== "string" || !validQuantity(row.cap, true)) ||
      (plan.stockConstraints ?? []).some(row => !validQuantity(row.max, true) ||
        !row.members.every(key => variants.some(variant => variant.key === key)))) return [];
  return variants;
}

function checkStock(plan, total) {
  const variants = knownStock(plan);
  if (!variants.length) throw Error("Stock is unknown. Review the original source before making a manual award.");
  if (variants.some(row => !validQuantity(total[row.key], true) || total[row.key] > row.cap) ||
      (plan.stockConstraints ?? []).some(row => row.members.reduce((sum,key) => sum + total[key], 0) > row.max)) {
    throw Error("The confirmed awards exceed the available or combined stock.");
  }
}

export function applyRc14ManualClaim(plan, previous, choice) {
  if (choice.reconcile) {
    if (previous) throw Error("Previous awards have already been reconciled for this reward.");
    const priorTotal = Object.fromEntries(knownStock(plan).map(row => [row.key, Number(choice.prior?.[row.key])]));
    checkStock(plan, priorTotal);
    return {priorTotal, receipts: []};
  }
  if (!previous) throw Error("Reconcile all earlier awards for this reward first.");
  const {reference, variant, recipient, quantity} = choice;
  if (!reference?.trim() || !recipient?.trim() || !validQuantity(quantity) ||
      !knownStock(plan).some(row => row.key === variant)) throw Error("Enter the recipient, valid quantity and an external receipt reference.");
  if (previous.receipts.some(row => row.reference === reference)) throw Error("This receipt is already recorded.");
  const total = {...previous.priorTotal};
  for (const row of previous.receipts) total[row.variant] += row.quantity;
  total[variant] += quantity;
  checkStock(plan, total);
  return {...previous, receipts: [...previous.receipts, {reference, variant, recipient, quantity}]};
}
