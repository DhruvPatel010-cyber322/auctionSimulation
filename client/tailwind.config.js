/** @type {import('tailwindcss').Config} */
export default {
    content: [
        "./index.html",
        "./src/**/*.{js,ts,jsx,tsx}",
    ],
    theme: {
        extend: {
            colors: {
                'auction-primary': '#0f172a', // Premium Black/Slate
                'auction-secondary': '#f59e0b', // Premium Gold
                'auction-bg': '#020617', // Very dark blue/black for backgrounds
                'auction-surface': '#1e293b', // Lighter slate for cards
                'admin-navy': '#070D1A', // Main dark navy sidebar
                'admin-navy-light': '#0B1324', // Secondary navy header/surfaces
                'admin-bg': '#0F172A', // Content background
                'admin-card': '#162033', // Card & table surface
                'admin-green': '#10B981', // Primary sports-inspired green accent
                'admin-gold': '#F59E0B', // Secondary championship gold
                'admin-danger': '#EF4444', // Danger / destructive
                'admin-info': '#3B82F6', // Info / status
            }
        },
    },
    plugins: [],
}
