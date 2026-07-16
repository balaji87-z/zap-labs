/** @type {import('tailwindcss').Config} */
// Lab 07 "Chatter" accent — rose. Keep the shared `ink` scale for a consistent shell.
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: '#f43f5e',
          soft: '#fb7185',
        },
        ink: {
          950: '#0a0710',
          900: '#140a11',
          850: '#1a0e16',
          800: '#22121c',
          700: '#2a1622',
          600: '#3a2130',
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
