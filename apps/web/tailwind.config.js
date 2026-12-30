/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ["class", '[data-theme="dark"]'],
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Inter Variable"', '"Inter"', "-apple-system", "BlinkMacSystemFont", "system-ui", "sans-serif"],
        mono: ['"JetBrains Mono"', "ui-monospace", "SFMono-Regular", "Consolas", "monospace"],
      },
      colors: {
        canvas: "var(--bg-canvas)",
        sidebar: "var(--bg-sidebar)",
        surface: {
          DEFAULT: "var(--bg-surface)",
          subtle: "var(--bg-surface-subtle)",
          hover: "var(--bg-surface-hover)",
          elevated: "var(--bg-surface-elevated)",
        },
        hairline: "var(--border-hairline)",
        "border-strong": "var(--border-strong)",
        "dotted-rule": "var(--border-dotted)",
        ink: {
          DEFAULT: "var(--ink-primary)",
          secondary: "var(--ink-secondary)",
          muted: "var(--ink-muted)",
        },
        accent: {
          DEFAULT: "var(--accent)",
          hover: "var(--accent-hover)",
          soft: "var(--accent-soft)",
          ink: "var(--accent-ink)",
          border: "var(--accent-border)",
        },
        status: {
          ok: "var(--status-ok)",
          "ok-bg": "var(--status-ok-bg)",
          "ok-border": "var(--status-ok-border)",
          warn: "var(--status-warn)",
          "warn-bg": "var(--status-warn-bg)",
          "warn-border": "var(--status-warn-border)",
          danger: "var(--status-danger)",
          "danger-bg": "var(--status-danger-bg)",
          "danger-border": "var(--status-danger-border)",
          info: "var(--status-info)",
          "info-bg": "var(--status-info-bg)",
          "info-border": "var(--status-info-border)",
        },
      },
      boxShadow: {
        surface: "var(--shadow-surface)",
        popover: "var(--shadow-popover)",
      },
    },
  },
  plugins: [],
};
