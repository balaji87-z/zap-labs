/** @type {import('tailwindcss').Config} */
// Lab 08 "Driftpad" accent — violet. Keep the shared `ink` scale for a consistent shell.
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: '#8b5cf6',
          soft: '#a78bfa',
        },
        ink: {
          950: '#0b0a14',
          900: '#141024',
          850: '#191330',
          800: '#1f1840',
          700: '#241d3a',
          600: '#3a2d5c',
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
