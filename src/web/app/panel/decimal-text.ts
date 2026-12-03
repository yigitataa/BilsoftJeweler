const integers = new Intl.NumberFormat("tr-TR");

export function decimalText(value: string, unit: string) {
  const [whole, fraction] = value.split(".");
  return `${integers.format(BigInt(whole))},${fraction} ${unit}`;
}
