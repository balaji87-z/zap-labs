/** @type {import('tailwindcss').Config} */
// Lab 06 "HelpHub" accent — cyan. Keep the shared `ink` scale for a consistent shell.
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: '#06b6d4',
          soft: '#22d3ee',
        },
        ink: {
          950: '#080b11',
          900: '#0b0f17',
          850: '#0f1520',
          800: '#141b28',
          700: '#1d2636',
          600: '#2a3546',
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
