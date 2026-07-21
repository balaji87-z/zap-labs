/** @type {import('tailwindcss').Config} */
// Lab 12 "Snapline" accent — sky blue (a clean SaaS / automation tone). Keep the shared
// `ink` slate scale for a consistent shell across labs.
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: '#0ea5e9',
          soft: '#38bdf8',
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
