/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        // Neutral palette per Application Design spec
        surface: "#f8f9fa",
        "surface-raised": "#ffffff",
        "text-primary": "#111827",
        "text-secondary": "#6b7280",
        accent: "#2563eb",
        // Status colors — always paired with textual labels
        success: "#16a34a",
        warning: "#d97706",
        error: "#dc2626",
        unknown: "#6b7280",
        shadow: "#7c3aed",
      },
      fontFamily: {
        sans: ["system-ui", "sans-serif"],
        mono: ["ui-monospace", "Consolas", "monospace"],
      },
    },
  },
  plugins: [],
};
