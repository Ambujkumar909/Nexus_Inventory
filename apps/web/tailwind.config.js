/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        nexus: {
          cream: '#FDFBF7',
          sand: '#F9F6F0',
          border: '#EAE3D5',
          dark: '#2C2C2C',
        },
      },
    },
  },
  plugins: [],
};
