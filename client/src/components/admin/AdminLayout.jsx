import React, { Suspense, useState } from 'react';
import { Outlet } from 'react-router-dom';
import { AdminProvider } from './AdminContext';
import AdminSidebar from './AdminSidebar';
import AdminHeader from './AdminHeader';
import AdminContextBar from './AdminContextBar';
import RouteFallback from '../RouteFallback';

const AdminLayoutInner = ({ children }) => {
    const [collapsed, setCollapsed] = useState(false);
    const [mobileOpen, setMobileOpen] = useState(false);

    return (
        <div className="min-h-screen bg-admin-bg text-slate-100 flex">
            <AdminSidebar
                collapsed={collapsed}
                onToggleCollapse={() => setCollapsed((prev) => !prev)}
                mobileOpen={mobileOpen}
                onCloseMobile={() => setMobileOpen(false)}
            />

            <div className="flex-1 flex flex-col min-w-0">
                <AdminHeader onOpenMobileNav={() => setMobileOpen(true)} />
                <AdminContextBar />
                <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1600px] w-full mx-auto">
                    <Suspense fallback={<RouteFallback dark label="Loading admin module..." />}>
                        {children || <Outlet />}
                    </Suspense>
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
