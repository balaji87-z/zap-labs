/** @type {import('tailwindcss').Config} */
// Give each lab its own accent by changing `brand`. Keep the `ink` scale so the
// dark shell is consistent across labs.
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: '#3b82f6',
          soft: '#60a5fa',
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
