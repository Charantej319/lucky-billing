import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AppShell } from './components/AppShell';
import { LoginPage } from './pages/LoginPage';
import { NoAccessPage } from './pages/NoAccessPage';
import { BillsListPage } from './pages/BillsListPage';
import { BillEditorPage } from './pages/BillEditorPage';
import { BillViewPage } from './pages/BillViewPage';
import { CustomersPage } from './pages/CustomersPage';
import { DashboardPage } from './pages/DashboardPage';
import { AdminPage } from './pages/AdminPage';

function AppRoutes() {
  const { session, profile, companies, loading } = useAuth();

  if (loading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 p-4">
        <img src="/logo-emblem.png" alt="Lucky Billing" className="mb-3 h-16 w-auto animate-pulse object-contain" />
        <p className="text-sm font-semibold text-slate-600">Loading Lucky Billing…</p>
      </div>
    );
  }

  if (!session) return <LoginPage />;
  if (!profile?.is_active || companies.length === 0) return <NoAccessPage />;

  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route path="/" element={<BillsListPage />} />
        <Route path="/bills/new" element={<BillEditorPage />} />
        <Route path="/bills/:id" element={<BillViewPage />} />
        <Route path="/bills/:id/edit" element={<BillEditorPage />} />
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/customers" element={<CustomersPage />} />
        <Route path="/admin" element={<AdminPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </BrowserRouter>
  );
}
