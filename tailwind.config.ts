import type { Config } from 'tailwindcss';

const config: Config = {
  darkMode: 'class',
  content: ['./src/**/*.{js,ts,jsx,tsx,mdx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-inter)', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['var(--font-mono)', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      colors: {
        paper: {
          50: '#FAF9F7',
          100: '#F4F2EE',
          200: '#E8E5DF',
          300: '#D6D1C7',
        },
        ink: {
          950: '#111110',
          900: '#191918',
          800: '#232321',
          700: '#31312E',
          600: '#4F4E49',
          500: '#6F6D66',
          400: '#9A978E',
        },
        accent: {
          600: '#2F5D50',
          700: '#244A3F',
          50: '#EEF4F1',
          900: '#172E28',
        },
      },
    },
  },
  plugins: [],
};

export default config;
