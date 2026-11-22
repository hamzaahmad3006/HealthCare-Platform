import { useState, useRef, useEffect } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useSelector } from 'react-redux';
import toast from 'react-hot-toast';
import { Menu, X, LogOut, User as UserIcon, Calendar, Settings, ChevronDown, FileText, Users, Plus, Siren, Loader2 } from 'lucide-react';
import clsx from 'clsx';
import { Button } from '../../constant/Button';
import { BrandLogo } from './BrandLogo';
import { NotificationBell } from './NotificationBell';
import { triggerOneClickEmergencySos } from '../booking/EmergencySosPanel';
import { extractApiError } from '../../helper/axios';
import type { RootState } from '../../redux/store';
import { useLogout } from '../../hooks/useLogout';

interface NavLinkSpec {
  to: string;
  label: string;
  hash?: boolean;
}

const PUBLIC_LINKS: NavLinkSpec[] = [
  { to: '/#services', label: 'Services', hash: true },
  { to: '/#how', label: 'How it works', hash: true },
  { to: '/#why', label: 'Why us', hash: true },
  { to: '/#faq', label: 'FAQ', hash: true },
];

const AUTH_LINKS: NavLinkSpec[] = [
  { to: '/my-bookings', label: 'My bookings' },
  { to: '/my-patients', label: 'My patients' },
  { to: '/my-reports', label: 'My reports' },
];

interface TopNavProps {
  variant?: 'transparent' | 'solid';
}

export function TopNav({ variant = 'solid' }: TopNavProps): JSX.Element {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [sosLoading, setSosLoading] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const logout = useLogout();
  const { accessToken, user } = useSelector((state: RootState) => state.auth);

  const isLoggedIn = Boolean(accessToken);
  const isAdmin = user?.role === 'ADMIN';
  const links = isLoggedIn ? AUTH_LINKS : PUBLIC_LINKS;

  const handleQuickSos = async (): Promise<void> => {
    if (sosLoading) return;
    setSosLoading(true);
    try {
      const res = await triggerOneClickEmergencySos({ serviceTypeCode: 'AMBULANCE' });
      toast.success(
        res.dispatchedStaff
          ? `🚨 Emergency SOS Dispatched! ${res.dispatchedStaff.fullName} (${res.dispatchedStaff.distanceKm} km away) is en route.`
          : `🚨 Emergency SOS #${res.booking.bookingNumber} dispatched!`,
      );
      navigate(`/my-bookings/${res.booking.id}`);
    } catch (err) {
      toast.error(extractApiError(err).message || 'Could not dispatch SOS');
    } finally {
      setSosLoading(false);
    }
  };

  const handleLogout = async (): Promise<void> => {
    setMobileOpen(false);
    await logout('/');
  };

  const handleNavClick = (
    e: React.MouseEvent<HTMLAnchorElement>,
    to: string,
    isHash?: boolean,
  ): void => {
    if (isHash || to.includes('#')) {
      const hash = to.split('#')[1];
      if (hash) {
        if (location.pathname === '/') {
          e.preventDefault();
          const target = document.getElementById(hash);
          if (target) {
            target.scrollIntoView({ behavior: 'smooth', block: 'start' });
            window.history.pushState(null, '', `#${hash}`);
          }
        }
      }
    }
  };

  const wrapperClass = clsx(
    'sticky top-0 z-40 transition-colors',
    variant === 'transparent'
      ? 'glass border-b border-ink-100/60'
      : 'bg-white border-b border-ink-100',
  );

  const isActive = (to: string): boolean => {
    if (to.startsWith('/#')) return false;
    return location.pathname === to;
  };

  return (
    <header className={wrapperClass}>
      <div className="max-w-7xl mx-auto px-6 py-3.5 flex items-center justify-between gap-4">
        <BrandLogo asLink to="/" size="md" subtitleText="PAKISTAN" />

        <nav className="hidden md:flex items-center gap-1.5 text-sm font-medium text-ink-600">
          {links.map((link) => (
            <Link
              key={link.to}
              to={link.to}
              onClick={(e) => handleNavClick(e, link.to, link.hash)}
              className={clsx(
                'px-3.5 py-2 rounded-xl transition-all cursor-pointer',
                isActive(link.to)
                  ? 'bg-brand-50 text-brand-700 font-semibold ring-1 ring-brand-200/70'
                  : 'hover:text-ink-900 hover:bg-ink-50',
              )}
            >
              {link.label}
            </Link>
          ))}
          {isAdmin ? (
            <Link
              to="/admin"
              className="px-3.5 py-2 rounded-xl hover:text-ink-900 hover:bg-ink-50 transition-all"
            >
              Admin
            </Link>
          ) : null}
        </nav>

        <div className="hidden md:flex items-center gap-2.5">
          {isLoggedIn ? (
            <>
              {user?.role === 'CUSTOMER' ? (
                <button
                  type="button"
                  onClick={() => void handleQuickSos()}
                  disabled={sosLoading}
                  title="1-Click Emergency SOS Priority Dispatch"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-xs font-extrabold shadow-sm shadow-rose-600/30 transition-all cursor-pointer"
                >
                  {sosLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <>
                      <span className="h-2 w-2 rounded-full bg-white animate-ping" />
                      <Siren className="h-3.5 w-3.5" />
                    </>
                  )}
                  <span>{sosLoading ? 'SOS...' : '1-Click SOS'}</span>
                </button>
              ) : null}
              {user?.role === 'CUSTOMER' && location.pathname !== '/book' ? (
                <Link to="/book">
                  <Button size="sm" leftIcon={<Plus className="h-3.5 w-3.5" />}>
                    Book visit
                  </Button>
                </Link>
              ) : null}
              <NotificationBell />
              <ProfileMenu user={user} onLogout={handleLogout} />
            </>
          ) : (
            <>
              <Link to="/auth/login">
                <Button variant="ghost" size="sm">
                  Sign in
                </Button>
              </Link>
              <Link to="/book">
                <Button size="sm">Book now</Button>
              </Link>
            </>
          )}
        </div>

        <button
          type="button"
          className="md:hidden p-2 rounded-lg text-ink-700 hover:bg-ink-100"
          onClick={() => setMobileOpen((v) => !v)}
          aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
          aria-expanded={mobileOpen}
        >
          {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
      </div>

      {mobileOpen ? (
        <div className="md:hidden border-t border-ink-100 bg-white animate-slide-down">
          <div className="px-6 py-4 space-y-3">
            {links.map((link) => (
              <Link
                key={link.to}
                to={link.to}
                onClick={(e) => {
                  setMobileOpen(false);
                  handleNavClick(e, link.to, link.hash);
                }}
                className="flex items-center gap-3 py-2 text-sm font-medium text-ink-700 hover:text-ink-900"
              >
                {link.hash ? null : <Calendar className="h-4 w-4 text-ink-400" />}
                {link.label}
              </Link>
            ))}
            {isAdmin ? (
              <Link
                to="/admin"
                onClick={() => setMobileOpen(false)}
                className="flex items-center gap-3 py-2 text-sm font-medium text-ink-700 hover:text-ink-900"
              >
                Admin dashboard
              </Link>
            ) : null}

            <div className="pt-3 border-t border-ink-100 flex flex-col gap-2">
              {isLoggedIn ? (
                <>
                  <Link
                    to="/my-patients"
                    onClick={() => setMobileOpen(false)}
                    className="flex items-center gap-3 py-2 text-sm font-medium text-ink-700 hover:text-ink-900"
                  >
                    <Users className="h-4 w-4 text-ink-400" />
                    My patients
                  </Link>
                  <Link
                    to="/my-reports"
                    onClick={() => setMobileOpen(false)}
                    className="flex items-center gap-3 py-2 text-sm font-medium text-ink-700 hover:text-ink-900"
                  >
                    <FileText className="h-4 w-4 text-ink-400" />
                    My reports
                  </Link>
                  <Link
                    to="/my-account"
                    onClick={() => setMobileOpen(false)}
                    className="flex items-center gap-3 py-2 text-sm font-medium text-ink-700 hover:text-ink-900"
                  >
                    <Settings className="h-4 w-4 text-ink-400" />
                    Account settings
                  </Link>
                  <Button variant="ghost" fullWidth onClick={handleLogout} leftIcon={<LogOut className="h-4 w-4" />}>
                    Sign out
                  </Button>
                </>
              ) : (
                <>
                  <Link to="/auth/login" onClick={() => setMobileOpen(false)}>
                    <Button variant="ghost" fullWidth>
                      Sign in
                    </Button>
                  </Link>
                  <Link to="/book" onClick={() => setMobileOpen(false)}>
                    <Button fullWidth>Book now</Button>
                  </Link>
                </>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </header>
  );
}

function ProfileMenu({
  user,
  onLogout,
}: {
  user: RootState['auth']['user'];
  onLogout: () => void | Promise<void>;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-2 px-2 py-1.5 rounded-lg text-sm text-ink-700 hover:bg-ink-100 transition-colors"
      >
        <div className="h-7 w-7 rounded-full bg-gradient-brand text-white flex items-center justify-center text-xs font-semibold">
          {user?.fullName?.charAt(0).toUpperCase() ?? <UserIcon className="h-3.5 w-3.5" />}
        </div>
        <span className="font-medium max-w-[130px] truncate">{user?.fullName ?? 'Account'}</span>
        <ChevronDown className={clsx('h-3.5 w-3.5 text-ink-400 transition-transform', open && 'rotate-180')} />
      </button>

      {open ? (
        <div className="absolute right-0 mt-1.5 w-48 bg-white rounded-2xl shadow-lg ring-1 ring-ink-100 py-1.5 z-50 animate-fade-in">
          <Link
            to="/my-patients"
            onClick={() => setOpen(false)}
            className="flex items-center gap-2.5 px-4 py-2.5 text-sm text-ink-700 hover:bg-ink-50 hover:text-ink-900 transition-colors"
          >
            <Users className="h-4 w-4 text-ink-400" />
            My patients
          </Link>
          <Link
            to="/my-reports"
            onClick={() => setOpen(false)}
            className="flex items-center gap-2.5 px-4 py-2.5 text-sm text-ink-700 hover:bg-ink-50 hover:text-ink-900 transition-colors"
          >
            <FileText className="h-4 w-4 text-ink-400" />
            My reports
          </Link>
          <Link
            to="/my-account"
            onClick={() => setOpen(false)}
            className="flex items-center gap-2.5 px-4 py-2.5 text-sm text-ink-700 hover:bg-ink-50 hover:text-ink-900 transition-colors"
          >
            <Settings className="h-4 w-4 text-ink-400" />
            Account settings
          </Link>
          <div className="my-1 border-t border-ink-100" />
          <button
            type="button"
            onClick={() => { setOpen(false); void onLogout(); }}
            className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm text-ink-700 hover:bg-danger-50 hover:text-danger-700 transition-colors"
          >
            <LogOut className="h-4 w-4" />
            Sign out
          </button>
        </div>
      ) : null}
    </div>
  );
}
