import { useEffect, useId, useRef, useState } from 'react'
import { Link, useLocation, useMatch, useNavigate } from 'react-router'
import wordmark from '../../assets/figma/wordmark.png'
import { TextAction } from '../ui/TextAction'
import { paths } from '../../routes/paths'
import { useAuth } from '../../features/auth/useAuth'
import './AppHeader.css'

type AppHeaderProps = {
  onHowItWorks: () => void
  onJoinLobby: () => void
}

export function AppHeader({ onHowItWorks, onJoinLobby }: AppHeaderProps) {
  const isHome = useMatch({ path: paths.home, end: true }) !== null
  const isLogin = useMatch(paths.login) !== null
  const isJoinLobby = useMatch(paths.joinLobby) !== null
  const isAdmin = useMatch(paths.admin) !== null
  const isPartnerAccess = useMatch({ path: paths.partnerAccess, end: true }) !== null
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const [logoutError, setLogoutError] = useState('')
  const [openMenu, setOpenMenu] = useState<'account' | 'mobile' | null>(null)
  const brand = useRef<HTMLAnchorElement>(null)
  const accountButton = useRef<HTMLButtonElement>(null)
  const mobileButton = useRef<HTMLButtonElement>(null)
  const accountMenu = useRef<HTMLDivElement>(null)
  const mobileMenu = useRef<HTMLElement>(null)
  const navigationHadFocus = useRef(false)
  const desktopNavigation = useRef<HTMLElement>(null)
  const mobileControls = useRef<HTMLDivElement>(null)
  const focusedRow = useRef<'desktop' | 'mobile' | null>(null)
  const accountId = useId()
  const mobileId = useId()
  const { user, signOut } = useAuth()
  const isGroups = pathname === paths.groups || pathname.startsWith(`${paths.groups}/`)
  const isSaved = pathname === paths.saved

  useEffect(() => {
    if (!openMenu) {
      navigationHadFocus.current = false
      return
    }
    const panel = openMenu === 'mobile' ? mobileMenu.current : accountMenu.current
    const toggle = openMenu === 'mobile' ? mobileButton.current : accountButton.current
    panel?.querySelector<HTMLElement>('a, button')?.focus()
    navigationHadFocus.current = !!panel?.contains(document.activeElement)

    const close = () => setOpenMenu(null)
    const closeOutside = (event: Event) => {
      if (!(event.target instanceof Node)) return
      if (panel?.contains(event.target) || toggle?.contains(event.target)) {
        navigationHadFocus.current = true
        return
      }
      // CSS can hide a focused option before the breakpoint change event fires.
      // Let that event move focus to the newly visible header control.
      if (!panel?.getClientRects().length) return
      navigationHadFocus.current = false
      close()
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
        toggle?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('focusin', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    window.addEventListener('popstate', close)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('focusin', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
      window.removeEventListener('popstate', close)
    }
  }, [openMenu])

  useEffect(() => {
    const mobile = window.matchMedia('(max-width: 60rem)')
    const close = (event: MediaQueryListEvent) => {
      const active = document.activeElement
      const focusOutsideHeader = active instanceof HTMLElement && active !== document.body
        && active !== document.documentElement && !active.closest('.app-header')
      const focusInMenu = navigationHadFocus.current || mobileMenu.current?.contains(active) || accountMenu.current?.contains(active)
        || active === mobileButton.current || active === accountButton.current
      const focusInRetiringRow = focusedRow.current === (event.matches ? 'desktop' : 'mobile')
      setOpenMenu(null)
      if (!focusOutsideHeader && (focusInMenu || focusInRetiringRow)) {
        (event.matches ? mobileButton.current : brand.current)?.focus({ preventScroll: true })
      }
    }
    mobile.addEventListener('change', close)
    return () => mobile.removeEventListener('change', close)
  }, [])

  const closeMenu = () => setOpenMenu(null)
  const howItWorks = () => {
    // The dialog must restore focus to a control that survives closing the menu.
    if (openMenu === 'mobile') mobileButton.current?.focus({ preventScroll: true })
    closeMenu()
    onHowItWorks()
  }
  const joinLobby = () => { closeMenu(); onJoinLobby() }
  const logOut = () => {
    closeMenu()
    void signOut().then(() => navigate(paths.home)).catch(error => setLogoutError(error.message))
  }

  return (
    <header
      className={`app-header${isHome ? ' app-header--home' : ''}`}
      onFocusCapture={event => {
        if (desktopNavigation.current?.contains(event.target)) focusedRow.current = 'desktop'
        else if (mobileControls.current?.contains(event.target) || mobileMenu.current?.contains(event.target)) focusedRow.current = 'mobile'
        else focusedRow.current = null
      }}
      onBlurCapture={event => {
        // A hidden row can blur before matchMedia runs; retain only that focus.
        if (!event.currentTarget.contains(event.relatedTarget) && event.target.getClientRects().length) focusedRow.current = null
      }}
    >
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <div className="app-header__inner">
        <Link ref={brand} className="app-header__brand" to={paths.home} aria-label="Fork Off home" onClick={closeMenu}>
          <img src={wordmark} width="793" height="366" alt="" />
        </Link>
        <nav ref={desktopNavigation} className="app-header__nav" aria-label="Main navigation">
          <TextAction to={paths.home} tone="nav" current={isHome} onClick={closeMenu}>Home</TextAction>
          <TextAction tone="nav" onClick={howItWorks}>How it works</TextAction>
          <TextAction tone="nav" current={isJoinLobby} onClick={joinLobby}>Join lobby</TextAction>
          {!user && <TextAction to={paths.groups} tone="nav" current={isGroups} onClick={closeMenu}>Groups</TextAction>}
          {user?.role === 'admin' && <TextAction to={paths.admin} tone="nav" current={isAdmin} onClick={closeMenu}>Admin</TextAction>}
          {user?.role === 'partner' && <TextAction to={paths.partnerAccess} tone="nav" current={isPartnerAccess} onClick={closeMenu}>Partner</TextAction>}
          {user ? (
            <div className="app-header__account">
              <TextAction
                ref={accountButton}
                className="app-header__account-toggle"
                tone="nav"
                current={isGroups || isSaved}
                aria-label={`Account options for ${user.username}`}
                aria-expanded={openMenu === 'account'}
                aria-controls={accountId}
                onClick={() => setOpenMenu(current => current === 'account' ? null : 'account')}
              >
                Account <span aria-hidden="true">⌄</span>
              </TextAction>
              {openMenu === 'account' && (
                <div ref={accountMenu} id={accountId} className="app-header__account-menu" role="group" aria-label="Account navigation">
                  <p className="app-header__user">Hi, {user.username}</p>
                  <TextAction to={paths.groups} tone="nav" current={isGroups} onClick={closeMenu}>Groups</TextAction>
                  <TextAction to={paths.saved} tone="nav" current={isSaved} onClick={closeMenu}>Saved</TextAction>
                  <TextAction tone="nav" onClick={logOut}>Log out</TextAction>
                </div>
              )}
            </div>
          ) : (
            <TextAction to={paths.login} state={isLogin ? undefined : { from: pathname }} tone="nav" current={isLogin} onClick={closeMenu}>Log in</TextAction>
          )}
        </nav>
        <div ref={mobileControls} className="app-header__mobile-controls">
          <TextAction className="app-header__join" tone="nav" current={isJoinLobby} onClick={joinLobby}>Join lobby</TextAction>
          <button
            ref={mobileButton}
            type="button"
            className="app-header__menu-toggle"
            aria-label={openMenu === 'mobile' ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={openMenu === 'mobile'}
            aria-controls={mobileId}
            onClick={() => setOpenMenu(current => current === 'mobile' ? null : 'mobile')}
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" focusable="false">
              {openMenu === 'mobile' ? <path d="m6 6 12 12M6 18 18 6" /> : <path d="M4 6h16M4 12h16M4 18h16" />}
            </svg>
          </button>
        </div>
        {openMenu === 'mobile' && (
          <nav ref={mobileMenu} id={mobileId} className="app-header__mobile-menu" aria-label="Main navigation">
            {user && <p className="app-header__user">Hi, {user.username}</p>}
            <TextAction to={paths.home} tone="nav" current={isHome} onClick={closeMenu}>Home</TextAction>
            <TextAction tone="nav" onClick={howItWorks}>How it works</TextAction>
            <TextAction to={paths.groups} tone="nav" current={isGroups} onClick={closeMenu}>Groups</TextAction>
            {user && <TextAction to={paths.saved} tone="nav" current={isSaved} onClick={closeMenu}>Saved</TextAction>}
            {user?.role === 'admin' && <TextAction to={paths.admin} tone="nav" current={isAdmin} onClick={closeMenu}>Admin</TextAction>}
            {user?.role === 'partner' && <TextAction to={paths.partnerAccess} tone="nav" current={isPartnerAccess} onClick={closeMenu}>Partner</TextAction>}
            {user ? <TextAction tone="nav" onClick={logOut}>Log out</TextAction> : <TextAction to={paths.login} state={isLogin ? undefined : { from: pathname }} tone="nav" current={isLogin} onClick={closeMenu}>Log in</TextAction>}
          </nav>
        )}
      </div>
      <div className="app-header__divider" />
      {logoutError && <p className="app-header__error" role="alert">{logoutError}</p>}
    </header>
  )
}
