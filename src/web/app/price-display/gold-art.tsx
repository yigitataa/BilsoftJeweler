import { useId } from "react";

// Metal üzerindeki yansımalar her çizim için ayrı bir SVG dolgusu kullanır.
export function GoldArt({ kind }: { kind: string }) {
  const id = useId();
  const metal = `url(#${id})`;
  const coin = kind === "XAU_FULL" || kind === "XAU_QUARTER";
  return (
    <svg viewBox="0 0 240 240" aria-hidden="true">
      <defs>
        <linearGradient id={id} x2="90%" y2="60%">
          {["#804509", "#ffd987", "#fff4be", "#c78a29", "#ffdf8a", "#995211", "#fff2ac", "#eeb349", "#8e5018"]
            .map((color, i) => <stop key={i} offset={i / 8} stopColor={color} />)}
        </linearGradient>
      </defs>
      {coin ? (
        <g transform={kind === "XAU_QUARTER" ? "translate(20 20) scale(.83333)" : undefined}>
          <circle cx="120" cy="123" r="104" fill="#834410" />
          <circle cx="120" cy="120" r="103" fill={metal} stroke="#ffe299" strokeWidth="2" />
          <g fill="none" stroke="#804411">
            <circle cx="120" cy="120" r="97" strokeWidth="5" strokeDasharray="1 3" />
            <circle cx="120" cy="120" r="90" />
            <circle cx="120" cy="120" r="64" />
            <circle cx="120" cy="120" r="60" strokeDasharray="1 3" strokeWidth="3" />
            {Array.from({ length: 36 }, (_, i) => (
              <path key={i} transform={`rotate(${i * 10} 120 120)`} d="M112 45Q120 27 128 45Q120 61 112 45L128 45" />
            ))}
          </g>
          <path fill="#8c4b11" stroke="#fff0ae" strokeWidth="1.5"
            d="M142 87a40 40 0 1 0 0 66a34 34 0 1 1 0-66M145 101l5 14h15l-12 9 5 15-13-9-13 9 5-15-12-9h15Z" />
        </g>
      ) : (
        <g transform="rotate(14 120 120)">
          <rect x="56" y="21" width="130" height="207" rx="20" fill="#9e5712" />
          <rect x="54" y="16" width="130" height="207" rx="20" fill={metal} stroke="#ffe7a0" strokeWidth="2" />
          <rect x="62" y="24" width="114" height="191" rx="15" fill="none" stroke="#905119" />
          <path d="M90 74l14-16h30l14 16-29 30ZM90 74h58M119 104l-12-30 12-16 12 16Z" stroke="#74400e" fill="none" strokeWidth="2" />
          <g fill="#72400f" textAnchor="middle" fontFamily="Georgia,serif">
            <text x="119" y="149" fontSize="40">1 g</text>
            <text x="119" y="184" fontSize="17" letterSpacing="3">ALTIN</text>
          </g>
        </g>
      )}
    </svg>
  );
}
