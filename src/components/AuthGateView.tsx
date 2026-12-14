import { FormEvent, useEffect, useState } from 'react';
import { Eye, EyeOff, KeyRound, Lock, Moon, ShieldCheck, Sun, UserCheck, X } from 'lucide-react';
import {
  type AuthSessionResponse,
  loginWithCredentials,
  setupAuthAccounts,
  updateAuthAccounts,
} from '../lib/api';

interface AuthGateViewProps {
  mode: 'checking' | 'setup' | 'login';
  managedByEnv: boolean;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  onAuthenticated: (session: AuthSessionResponse) => void;
}

export function AuthGateView({
  mode,
  managedByEnv,
  darkMode,
  onToggleDarkMode,
  onAuthenticated,
}: AuthGateViewProps) {
  // Login state
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showLoginPass, setShowLoginPass] = useState(false);

  // First-run 2-account setup state
  const [user1, setUser1] = useState('');
  const [pass1, setPass1] = useState('');
  const [showPass1, setShowPass1] = useState(false);
  const [user2, setUser2] = useState('');
  const [pass2, setPass2] = useState('');
  const [showPass2, setShowPass2] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLoginSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanUser = username.trim();
    if (!cleanUser || !password) {
      setError('Veuillez saisir votre identifiant et votre mot de passe.');
      return;
    }
    setSubmitting(true);
    try {
      const session = await loginWithCredentials(cleanUser, password);
      setPassword('');
      onAuthenticated(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Identifiant ou mot de passe incorrect.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSetupSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const u1 = user1.trim();
    const u2 = user2.trim();
    if (u1.length < 2 || u2.length < 2 || /\s/.test(u1) || /\s/.test(u2)) {
      setError('Chaque identifiant doit contenir 2 à 48 caractères sans espace.');
      return;
    }
    if (u1.toLowerCase() === u2.toLowerCase()) {
      setError('Les deux identifiants autorisés doivent être distincts.');
      return;
    }
    if (pass1.length < 6 || pass2.length < 6) {
      setError('Chaque mot de passe doit contenir au moins 6 caractères.');
      return;
    }

    setSubmitting(true);
    try {
      const session = await setupAuthAccounts([
        { username: u1, password: pass1 },
        { username: u2, password: pass2 },
      ]);
      setPass1('');
      setPass2('');
      onAuthenticated(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossible d’enregistrer les 2 accès.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <header className="h-14 px-5 sm:px-8 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <Lock className="w-4 h-4 text-teal-700 dark:text-teal-400" />
          <span className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Prob QG
          </span>
        </div>
        <button
          type="button"
          onClick={onToggleDarkMode}
          className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
        >
          {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          <span>{darkMode ? 'Mode clair' : 'Mode sombre'}</span>
        </button>
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-8">
        {mode === 'checking' ? (
          <div className="w-full max-w-md border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-8 text-center space-y-3">
            <p className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
              Vérification de l’accès Prob QG…
            </p>
            <div className="w-40 h-1 bg-slate-100 dark:bg-slate-800 mx-auto overflow-hidden rounded-sm">
              <div className="h-full w-1/2 bg-teal-700 dark:bg-teal-500 animate-pulse" />
            </div>
          </div>
        ) : mode === 'setup' ? (
          <div className="w-full max-w-2xl border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden shadow-xs">
            <div className="px-6 py-5 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-4">
              <div>
                <h1 className="font-display text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                  Configuration des 2 accès Prob QG
                </h1>
                <p className="mt-1 text-xs sm:text-sm text-slate-600 dark:text-slate-400">
                  Définissez vos 2 identifiants autorisés et leurs 2 mots de passe associés. Seuls ces 2 accès
                  pourront ouvrir l’application.
                </p>
              </div>
              <ShieldCheck className="w-5 h-5 text-teal-700 dark:text-teal-400 shrink-0 mt-0.5" />
            </div>

            <form onSubmit={handleSetupSubmit} className="p-6 space-y-6">
              {error && (
                <div
                  role="alert"
                  className="px-4 py-3 rounded-md border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-xs sm:text-sm text-rose-800 dark:text-rose-200"
                >
                  {error}
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {/* Account 1 */}
                <fieldset className="border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-4 bg-slate-50/60 dark:bg-slate-950/40">
                  <legend className="px-2 text-xs font-semibold uppercase tracking-wider text-teal-800 dark:text-teal-300 font-mono-num">
                    Accès autorisé n° 1
                  </legend>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="setup-user-1"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Identifiant 1
                    </label>
                    <input
                      id="setup-user-1"
                      type="text"
                      value={user1}
                      onChange={(e) => setUser1(e.target.value)}
                      autoComplete="off"
                      required
                      minLength={2}
                      maxLength={48}
                      placeholder="Ex. admin_qg"
                      className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-600"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="setup-pass-1"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Mot de passe lié 1
                    </label>
                    <div className="relative">
                      <input
                        id="setup-pass-1"
                        type={showPass1 ? 'text' : 'password'}
                        value={pass1}
                        onChange={(e) => setPass1(e.target.value)}
                        autoComplete="new-password"
                        required
                        minLength={6}
                        placeholder="6 caractères minimum"
                        className="w-full pl-3 pr-9 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-600"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPass1((v) => !v)}
                        aria-label={showPass1 ? 'Masquer le mot de passe 1' : 'Afficher le mot de passe 1'}
                        className="absolute inset-y-0 right-0 px-2.5 flex items-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                      >
                        {showPass1 ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                </fieldset>

                {/* Account 2 */}
                <fieldset className="border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-4 bg-slate-50/60 dark:bg-slate-950/40">
                  <legend className="px-2 text-xs font-semibold uppercase tracking-wider text-teal-800 dark:text-teal-300 font-mono-num">
                    Accès autorisé n° 2
                  </legend>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="setup-user-2"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Identifiant 2
                    </label>
                    <input
                      id="setup-user-2"
                      type="text"
                      value={user2}
                      onChange={(e) => setUser2(e.target.value)}
                      autoComplete="off"
                      required
                      minLength={2}
                      maxLength={48}
                      placeholder="Ex. operateur_2"
                      className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-600"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="setup-pass-2"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Mot de passe lié 2
                    </label>
                    <div className="relative">
                      <input
                        id="setup-pass-2"
                        type={showPass2 ? 'text' : 'password'}
                        value={pass2}
                        onChange={(e) => setPass2(e.target.value)}
                        autoComplete="new-password"
                        required
                        minLength={6}
                        placeholder="6 caractères minimum"
                        className="w-full pl-3 pr-9 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-600"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPass2((v) => !v)}
                        aria-label={showPass2 ? 'Masquer le mot de passe 2' : 'Afficher le mot de passe 2'}
                        className="absolute inset-y-0 right-0 px-2.5 flex items-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                      >
                        {showPass2 ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                </fieldset>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Les mots de passe sont hachés sur le serveur (scrypt) et jamais stockés en clair.
                </p>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <UserCheck className="w-4 h-4" />
                  <span>{submitting ? 'Enregistrement…' : 'Enregistrer et ouvrir Prob QG'}</span>
                </button>
              </div>
            </form>
          </div>
        ) : (
          <div className="w-full max-w-md border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden shadow-xs">
            <div className="px-6 py-5 border-b border-slate-200 dark:border-slate-800">
              <h1 className="font-display text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                Connexion à Prob QG
              </h1>
              <p className="mt-1 text-xs sm:text-sm text-slate-600 dark:text-slate-400">
                Saisissez l’un des 2 identifiants autorisés et son mot de passe associé pour accéder à la plateforme.
              </p>
            </div>

            <form onSubmit={handleLoginSubmit} className="p-6 space-y-4">
              {error && (
                <div
                  role="alert"
                  className="px-3.5 py-2.5 rounded-md border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-800 dark:text-rose-200"
                >
                  {error}
                </div>
              )}

              <div className="space-y-1.5">
                <label
                  htmlFor="login-username"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Identifiant
                </label>
                <input
                  id="login-username"
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="username"
                  autoFocus
                  required
                  placeholder="Votre identifiant"
                  className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="login-password"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Mot de passe
                </label>
                <div className="relative">
                  <input
                    id="login-password"
                    type={showLoginPass ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="current-password"
                    required
                    placeholder="Votre mot de passe"
                    className="w-full pl-3 pr-9 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-600"
                  />
                  <button
                    type="button"
                    onClick={() => setShowLoginPass((v) => !v)}
                    aria-label={showLoginPass ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
                    className="absolute inset-y-0 right-0 px-2.5 flex items-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {showLoginPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {managedByEnv && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Les 2 accès autorisés sont configurés via les variables d’environnement du serveur.
                </p>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-md transition-colors whitespace-nowrap cursor-pointer"
              >
                <KeyRound className="w-4 h-4" />
                <span>{submitting ? 'Vérification…' : 'Ouvrir Prob QG'}</span>
              </button>
            </form>
          </div>
        )}
      </main>
    </div>
  );
}

interface ManageAccountsModalProps {
  open: boolean;
  existingUsernames: string[];
  onClose: () => void;
  onUpdated: (session: AuthSessionResponse) => void;
}

export function ManageAccountsModal({
  open,
  existingUsernames,
  onClose,
  onUpdated,
}: ManageAccountsModalProps) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [user1, setUser1] = useState(existingUsernames[0] || '');
  const [pass1, setPass1] = useState('');
  const [user2, setUser2] = useState(existingUsernames[1] || '');
  const [pass2, setPass2] = useState('');
  const [showPass1, setShowPass1] = useState(false);
  const [showPass2, setShowPass2] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setUser1(existingUsernames[0] || '');
    setUser2(existingUsernames[1] || '');
    setCurrentPassword('');
    setPass1('');
    setPass2('');
    setError(null);
  }, [open, existingUsernames]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const u1 = user1.trim();
    const u2 = user2.trim();
    if (!currentPassword) {
      setError('Veuillez confirmer votre mot de passe actuel.');
      return;
    }
    if (u1.length < 2 || u2.length < 2 || /\s/.test(u1) || /\s/.test(u2)) {
      setError('Chaque identifiant doit contenir 2 à 48 caractères sans espace.');
      return;
    }
    if (u1.toLowerCase() === u2.toLowerCase()) {
      setError('Les deux identifiants doivent être distincts.');
      return;
    }
    if (pass1.length < 6 || pass2.length < 6) {
      setError('Chaque nouveau mot de passe doit contenir au moins 6 caractères.');
      return;
    }

    setSubmitting(true);
    try {
      const nextSession = await updateAuthAccounts(currentPassword, [
        { username: u1, password: pass1 },
        { username: u2, password: pass2 },
      ]);
      onUpdated(nextSession);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur lors de la mise à jour des accès.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-slate-950/60" onClick={onClose} aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="manage-accounts-title"
        className="relative z-10 w-full max-w-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg shadow-xl overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div>
            <h2
              id="manage-accounts-title"
              className="font-display text-base font-bold text-slate-900 dark:text-slate-100"
            >
              Modifier les 2 accès Prob QG
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Définissez les 2 identifiants autorisés et leurs nouveaux mots de passe liés.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          {error && (
            <div
              role="alert"
              className="px-3.5 py-2.5 rounded-md border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-800 dark:text-rose-200"
            >
              {error}
            </div>
          )}

          <div className="space-y-1.5">
            <label
              htmlFor="manage-current-pass"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Mot de passe actuel (confirmation requise)
            </label>
            <input
              id="manage-current-pass"
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              autoComplete="current-password"
              required
              placeholder="Saisissez votre mot de passe actuel"
              className="w-full px-3 py-2 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-600"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="border border-slate-200 dark:border-slate-800 rounded-md p-3.5 space-y-3 bg-slate-50/60 dark:bg-slate-950/40">
              <div className="text-xs font-semibold text-teal-800 dark:text-teal-300 font-mono-num">
                Accès n° 1
              </div>
              <div className="space-y-1">
                <label htmlFor="manage-user-1" className="block text-xs text-slate-600 dark:text-slate-400">
                  Identifiant 1
                </label>
                <input
                  id="manage-user-1"
                  type="text"
                  value={user1}
                  onChange={(e) => setUser1(e.target.value)}
                  required
                  minLength={2}
                  maxLength={48}
                  className="w-full px-2.5 py-1.5 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="manage-pass-1" className="block text-xs text-slate-600 dark:text-slate-400">
                  Nouveau mot de passe 1
                </label>
                <div className="relative">
                  <input
                    id="manage-pass-1"
                    type={showPass1 ? 'text' : 'password'}
                    value={pass1}
                    onChange={(e) => setPass1(e.target.value)}
                    autoComplete="new-password"
                    required
                    minLength={6}
                    placeholder="6 caractères min."
                    className="w-full pl-2.5 pr-8 py-1.5 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPass1((v) => !v)}
                    aria-label={showPass1 ? 'Masquer' : 'Afficher'}
                    className="absolute inset-y-0 right-0 px-2 flex items-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {showPass1 ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
            </div>

            <div className="border border-slate-200 dark:border-slate-800 rounded-md p-3.5 space-y-3 bg-slate-50/60 dark:bg-slate-950/40">
              <div className="text-xs font-semibold text-teal-800 dark:text-teal-300 font-mono-num">
                Accès n° 2
              </div>
              <div className="space-y-1">
                <label htmlFor="manage-user-2" className="block text-xs text-slate-600 dark:text-slate-400">
                  Identifiant 2
                </label>
                <input
                  id="manage-user-2"
                  type="text"
                  value={user2}
                  onChange={(e) => setUser2(e.target.value)}
                  required
                  minLength={2}
                  maxLength={48}
                  className="w-full px-2.5 py-1.5 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="manage-pass-2" className="block text-xs text-slate-600 dark:text-slate-400">
                  Nouveau mot de passe 2
                </label>
                <div className="relative">
                  <input
                    id="manage-pass-2"
                    type={showPass2 ? 'text' : 'password'}
                    value={pass2}
                    onChange={(e) => setPass2(e.target.value)}
                    autoComplete="new-password"
                    required
                    minLength={6}
                    placeholder="6 caractères min."
                    className="w-full pl-2.5 pr-8 py-1.5 text-sm rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPass2((v) => !v)}
                    aria-label={showPass2 ? 'Masquer' : 'Afficher'}
                    className="absolute inset-y-0 right-0 px-2 flex items-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {showPass2 ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-md whitespace-nowrap cursor-pointer"
            >
              {submitting ? 'Mise à jour…' : 'Enregistrer les 2 accès'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
