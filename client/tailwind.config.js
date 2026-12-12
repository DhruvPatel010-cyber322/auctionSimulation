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
                'admin-sidebar': '#111827', // Dark charcoal left navigation
                'admin-navy': '#111827', // Legacy alias matching sidebar
                'admin-navy-light': '#1F2937', // Secondary sidebar / dark surface alias
                'admin-bg': '#F8FAFC', // Clean light admin canvas background
                'admin-card': '#FFFFFF', // Crisp white card & table surfaces
                'admin-border': '#E2E8F0', // Subtle slate divider/border
                'admin-text': '#111827', // Primary high-contrast dark text
                'admin-muted': '#64748B', // Secondary slate label text
                'admin-green': '#059669', // Primary emerald action accent
                'admin-gold': '#D97706', // Warning / championship accent
                'admin-danger': '#DC2626', // Accessible danger accent
                'admin-info': '#2563EB', // Accessible info accent
            }
        },
    },
    plugins: [],
}
