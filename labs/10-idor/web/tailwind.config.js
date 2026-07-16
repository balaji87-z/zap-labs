/** @type {import('tailwindcss').Config} */
// Lab 10 "Vaultly" accent — teal. Keep the shared `ink` slate scale for a consistent shell.
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: '#14b8a6',
          soft: '#2dd4bf',
        },
        ink: {
          950: '#07100f',
          900: '#0b1614',
          850: '#0f1d1a',
          800: '#142523',
          700: '#1d302d',
          600: '#294240',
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
