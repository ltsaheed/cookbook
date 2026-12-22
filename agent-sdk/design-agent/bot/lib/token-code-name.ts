import type { BrandToken } from "./baseline-schema.js";
import type { Styling } from "./config.js";

/** What a developer types for this token. A name set in Figma always wins. */
export function tokenCodeName(token: BrandToken, styling: Styling): string {
  if (token.webName !== null && token.webName !== "") {
    return token.webName;
  }

  const parts = token.name.split(/[^A-Za-z0-9]+/).filter((part) => part !== "");
  const kebab = parts.join("-").toLowerCase();
  switch (styling) {
    case "css-variables":
      return `var(--${kebab})`;
    case "tailwind":
      return `(--${kebab})`;
    case "stylex": {
      const [first = "", ...rest] = kebab.split("-");
      return `tokens.${first}${rest.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("")}`;
    }
    default: {
      const exhaustive: never = styling;
      return exhaustive;
    }
  }
}
