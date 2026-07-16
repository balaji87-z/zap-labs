/** @type {import('tailwindcss').Config} */
// Lab 09 "Sentinel" accent — rose/red (a WAF/firewall vibe). Keep the shared `ink`
// scale (warm-neutral here) for a consistent shell.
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
          950: '#0c0a09',
          900: '#141010',
          850: '#1b1414',
          800: '#241a1a',
          700: '#2a1c1c',
          600: '#4a2531',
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
