// Satış ve stok önizlemesi yalnızca bu sentetik kataloğu kullanır.
// Hesaplanan örnek tutarlar kuruş, stok ağırlıkları miligram olarak saklanır.
export type PreviewProduct = {
  barcode: string;
  name: string;
  fineness: string;
  physicalMg: number;
  fineMg: number;
  metalCents: number;
  laborCents: number;
};

export const previewProducts: readonly PreviewProduct[] = [
  {
    barcode: "BK-D000001", name: "Gümüş kolye ucu · Ay taşı", fineness: "925 milyem",
    physicalMg: 2500, fineMg: 2313, metalCents: 93000, laborCents: 32000,
  },
  {
    barcode: "BK-D000002",
    name: "El işçiliği çift sıra burgu desenli, ince zincir detaylı sarı altın bileklik",
    fineness: "22 ayar", physicalMg: 6284, fineMg: 5760, metalCents: 2903750, laborCents: 124750,
  },
  {
    barcode: "BK-D000003", name: "Mat yüzeyli bombeli alyans", fineness: "14 ayar",
    physicalMg: 3648, fineMg: 2134, metalCents: 1075650, laborCents: 84350,
  },
  {
    barcode: "BK-D000004", name: "Kalem işlemeli damla küpe", fineness: "22 ayar",
    physicalMg: 4916, fineMg: 4506, metalCents: 2275125, laborCents: 138375,
  },
];

export const previewCashMovements = [
  { label: "Açılış bakiyesi", cents: 200000 },
  { label: "Nakit satış", cents: 125000 },
  { label: "Nakit iade", cents: -125000 },
];

const tryNumber = new Intl.NumberFormat("tr-TR", {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const gramNumber = new Intl.NumberFormat("tr-TR", {
  minimumFractionDigits: 3, maximumFractionDigits: 3,
});

export function formatLira(cents: number) {
  return `${tryNumber.format(cents / 100)} TL`;
}

export function formatGrams(milligrams: number) {
  return `${gramNumber.format(milligrams / 1000)} g`;
}

export function parseCountedCents(input: string): number | null {
  const match = /^(\d{1,7})(?:[,.](\d{1,2}))?$/.exec(input.trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}
