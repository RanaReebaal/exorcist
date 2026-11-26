/** Hand-drawn ghost. Colours and glow come from CSS (see styles.css). Decorative: the card has a text status. */

interface Props {
  status: "active" | "restless" | "banished";
}

const BODY =
  "M60 10 C32 9 15 30 15 60 C15 82 14 104 12 126 C11 136 19 140 25 132 " +
  "C30 125 36 125 40 133 C44 141 52 141 56 132 C60 125 66 125 70 133 " +
  "C74 141 82 141 86 132 C90 125 96 125 100 132 C106 141 109 134 108 126 " +
  "C106 104 105 82 105 60 C105 30 88 11 60 10 Z";

export function GhostSvg({ status }: Props) {
  const banished = status === "banished";
  return (
    <svg
      className="ghost-svg"
      viewBox="0 0 120 150"
      aria-hidden="true"
      focusable="false"
    >
      <path className="ghost-shape" d={BODY} />
      {/* A wobbly second stroke gives the outline a hand-drawn feel. */}
      <path
        className="ghost-sketch"
        d="M22 62 C22 38 38 20 60 18 M24 100 C23 112 22 120 21 128"
        fill="none"
      />
      {banished ? (
        <g className="ghost-face" fill="none" strokeLinecap="round">
          <path d="M39 52 L51 66 M51 52 L39 66" />
          <path d="M69 52 L81 66 M81 52 L69 66" />
          <path d="M50 90 Q60 84 70 90" />
        </g>
      ) : (
        <g className="ghost-face" strokeLinecap="round">
          <ellipse className="ghost-eye" cx="45" cy="59" rx="6" ry="9" />
          <ellipse className="ghost-eye" cx="75" cy="59" rx="6" ry="9" />
          {status === "restless" ? (
            <ellipse cx="60" cy="88" rx="6" ry="8" className="ghost-eye" />
          ) : (
            <path d="M50 84 Q60 94 70 84" fill="none" />
          )}
        </g>
      )}
    </svg>
  );
}
