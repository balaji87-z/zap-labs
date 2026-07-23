/** @type {import('tailwindcss').Config} */
// Lab 15 "Ledgerline" accent — orange (a finance/ledger tone). Keep the shared `ink` slate scale
// for a consistent shell across labs.
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: '#f97316',
          soft: '#fb923c',
        },
        ink: {
          950: '#0a0a0b',
          900: '#131316',
          850: '#191920',
          800: '#20202a',
          700: '#2b2b36',
          600: '#3d3d49',
        },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', 'Segoe UI', 'Roboto', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
      },
    },
  },
  plugins: [],
};
