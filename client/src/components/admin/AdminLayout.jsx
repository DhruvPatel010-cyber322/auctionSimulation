import React, { Suspense, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { AdminProvider } from './AdminContext';
import AdminSidebar from './AdminSidebar';
import AdminHeader from './AdminHeader';
import AdminContextBar from './AdminContextBar';
import RouteFallback from '../RouteFallback';
import ErrorBoundary from '../ErrorBoundary';

const AdminLayoutInner = ({ children }) => {
    const location = useLocation();
    const [collapsed, setCollapsed] = useState(false);
    const [mobileOpen, setMobileOpen] = useState(false);

    return (
        <div className="min-h-screen bg-[#F8FAFC] text-[#111827] flex">
            <AdminSidebar
                collapsed={collapsed}
                onToggleCollapse={() => setCollapsed((prev) => !prev)}
                mobileOpen={mobileOpen}
                onCloseMobile={() => setMobileOpen(false)}
            />

            <div className="flex-1 flex flex-col min-w-0">
                <AdminHeader onOpenMobileNav={() => setMobileOpen(true)} />
                <div className="md:hidden">
                    <AdminContextBar compactMobile />
                </div>
                <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
                    <ErrorBoundary resetKey={location.pathname}>
                        <Suspense fallback={<RouteFallback label="Loading view..." />}>
                            {children || <Outlet />}
                        </Suspense>
                    </ErrorBoundary>
                </main>
            </div>
        </div>
    );
};

const AdminLayout = ({ children }) => {
    return (
        <AdminProvider>
            <AdminLayoutInner>{children}</AdminLayoutInner>
        </AdminProvider>
    );
};

export default AdminLayout;
