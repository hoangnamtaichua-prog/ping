export type ThemeId = "obsidian" | "midnight" | "paper" | "terminal";

export interface ThemeMeta {
  id: ThemeId;
  name: string;
  tagline: string;
  swatchBg: string;
  swatchCard: string;
  swatchAccent: string;
  metaThemeColor: string;
}

export const THEMES: ThemeMeta[] = [
  {
    id: "obsidian",
    name: "Obsidian Quant",
    tagline: "Matte graphite & USDC emerald",
    swatchBg: "#0B0D10",
    swatchCard: "#14181F",
    swatchAccent: "#2EE59D",
    metaThemeColor: "#0B0D10",
  },
  {
    id: "midnight",
    name: "Midnight Slate",
    tagline: "Deep navy & ice blue",
    swatchBg: "#0D1420",
    swatchCard: "#162030",
    swatchAccent: "#56A8FF",
    metaThemeColor: "#0D1420",
  },
  {
    id: "paper",
    name: "Swiss Paper",
    tagline: "Warm off-white & forest ink",
    swatchBg: "#F4F3EE",
    swatchCard: "#FFFFFF",
    swatchAccent: "#0A7E56",
    metaThemeColor: "#F4F3EE",
  },
  {
    id: "terminal",
    name: "Terminal Amber",
    tagline: "Dark desk & precision amber",
    swatchBg: "#0A0A09",
    swatchCard: "#151412",
    swatchAccent: "#F2A93B",
    metaThemeColor: "#0A0A09",
  },
];

const THEME_STORAGE_KEY = "ping_theme_v2";

export function loadTheme(): ThemeId {
  const saved = localStorage.getItem(THEME_STORAGE_KEY) as ThemeId | null;
  if (saved && THEMES.some((t) => t.id === saved)) {
    return saved;
  }
  return "obsidian";
}

export function applyTheme(id: ThemeId): void {
  document.documentElement.setAttribute("data-theme", id);
  localStorage.setItem(THEME_STORAGE_KEY, id);
  const meta = THEMES.find((t) => t.id === id);
  if (meta) {
    const tag = document.querySelector('meta[name="theme-color"]');
    if (tag) tag.setAttribute("content", meta.metaThemeColor);
  }
}
