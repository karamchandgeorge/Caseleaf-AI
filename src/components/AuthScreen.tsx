import React, { useState } from 'react';
import { Scale, ArrowRight, CheckCircle2 } from 'lucide-react';
import { apiFetch, setStoredToken } from '../lib/api.ts';
import type { SystemStatus, UserProfile } from '../types/caseleaf.ts';

interface AuthScreenProps {
  status: SystemStatus | null;
  onAuthenticated: (user: UserProfile) => void;
}

export function AuthScreen({ status, onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'register' | 'reset'>('register');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [roleLabel, setRoleLabel] = useState('Advocate');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);
    try {
      if (mode === 'reset') {
        const res = await apiFetch<{ message: string }>('/api/auth/reset-request', {
          method: 'POST',
          body: JSON.stringify({ email }),
        });
        setNotice(res.message);
      } else if (mode === 'register') {
        const res = await apiFetch<{
          token?: string;
          user?: UserProfile;
          requiresEmailConfirmation?: boolean;
          message?: string;
        }>('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({ email, password, fullName, roleLabel }),
        });
        if (res.requiresEmailConfirmation) {
          setNotice(res.message || 'Check your email for the confirmation link.');
        } else if (res.token && res.user) {
          setStoredToken(res.token);
          onAuthenticated(res.user);
        }
      } else {
        const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        setStoredToken(res.token);
        onAuthenticated(res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FAFBF9] text-[#13221B] flex flex-col lg:flex-row">
      {/* Left editorial brand panel */}
      <div className="lg:w-[46%] bg-[#143A2A] text-[#FAFBF9] px-8 py-12 lg:px-14 lg:py-16 flex flex-col justify-between">
        <div className="flex items-center gap-2.5">
          <Scale className="w-5 h-5 text-[#E8DBB9]" aria-hidden="true" />
          <span className="font-editorial text-xl tracking-tight text-white">Caseleaf AI</span>
        </div>

        <div className="my-12 max-w-md space-y-6">
          <h1 className="font-editorial text-4xl lg:text-[42px] leading-[1.15] text-white font-medium">
            Legal research grounded in your case file.
          </h1>
          <p className="text-[15px] leading-relaxed text-[#D7E2DC]">
            Built for advocates, clerks, and law students in India. Every statement links back to the exact clause, scanned page, or timestamp you approved.
          </p>

          <div className="pt-4 space-y-3 border-t border-white/15 text-sm text-[#D7E2DC]">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="w-4 h-4 mt-0.5 text-[#E8DBB9] shrink-0" />
              <span>Private matter isolation across search, history, citations, and exports.</span>
            </div>
            <div className="flex items-start gap-3">
              <CheckCircle2 className="w-4 h-4 mt-0.5 text-[#E8DBB9] shrink-0" />
              <span>Careful scan cleanup that flags uncertain amounts, missing prices, and unsigned drafts.</span>
            </div>
            <div className="flex items-start gap-3">
              <CheckCircle2 className="w-4 h-4 mt-0.5 text-[#E8DBB9] shrink-0" />
              <span>Includes a fictional Indian arbitration dispute to explore immediately.</span>
            </div>
          </div>
        </div>

        <div className="text-xs text-[#A8BEB2]">
          {status?.supabaseConfigured
            ? 'Connected to Supabase Auth & private storage'
            : 'Local workspace mode active · Ready for Supabase when configured'}
        </div>
      </div>

      {/* Right clean auth form */}
      <div className="flex-1 flex items-center justify-center px-6 py-12 lg:px-16">
        <div className="w-full max-w-[400px] space-y-7">
          <div className="space-y-2">
            <h2 className="font-editorial text-3xl text-[#13221B] font-medium">
              {mode === 'register'
                ? 'Create your workspace'
                : mode === 'login'
                  ? 'Welcome back'
                  : 'Reset password'}
            </h2>
            <p className="text-sm text-[#52635A]">
              {mode === 'register'
                ? 'Register with email to keep your cases, notes, and documents strictly private.'
                : mode === 'login'
                  ? 'Sign in to resume your research matters and verified citations.'
                  : 'Enter your email to request a reset link.'}
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-[#EDF2EF] rounded-md">
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError('');
                setNotice('');
              }}
              className={`flex-1 py-2 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                mode === 'register'
                  ? 'bg-white text-[#143A2A] shadow-sm'
                  : 'text-[#52635A] hover:text-[#13221B]'
              }`}
            >
              Register
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError('');
                setNotice('');
              }}
              className={`flex-1 py-2 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                mode === 'login'
                  ? 'bg-white text-[#143A2A] shadow-sm'
                  : 'text-[#52635A] hover:text-[#13221B]'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('reset');
                setError('');
                setNotice('');
              }}
              className={`flex-1 py-2 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                mode === 'reset'
                  ? 'bg-white text-[#143A2A] shadow-sm'
                  : 'text-[#52635A] hover:text-[#13221B]'
              }`}
            >
              Reset
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'register' && (
              <>
                <div className="space-y-1.5">
                  <label htmlFor="full-name" className="block text-xs font-medium text-[#13221B]">
                    Full name
                  </label>
                  <input
                    id="full-name"
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Ananya Sharma"
                    className="w-full h-11 px-3.5 text-sm bg-white border border-[#DFE6E1] rounded-md text-[#13221B] placeholder:text-[#8B9B92] focus:border-[#1D4D38]"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="role-label" className="block text-xs font-medium text-[#13221B]">
                    Role
                  </label>
                  <select
                    id="role-label"
                    value={roleLabel}
                    onChange={(e) => setRoleLabel(e.target.value)}
                    className="w-full h-11 px-3 text-sm bg-white border border-[#DFE6E1] rounded-md text-[#13221B] focus:border-[#1D4D38]"
                  >
                    <option value="Advocate">Advocate</option>
                    <option value="Law Student">Law Student</option>
                    <option value="In-House Counsel">In-House Counsel</option>
                    <option value="Researcher">Legal Researcher</option>
                  </select>
                </div>
              </>
            )}

            <div className="space-y-1.5">
              <label htmlFor="email" className="block text-xs font-medium text-[#13221B]">
                Email address
              </label>
              <input
                id="email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@chambers.in"
                className="w-full h-11 px-3.5 text-sm bg-white border border-[#DFE6E1] rounded-md text-[#13221B] placeholder:text-[#8B9B92] focus:border-[#1D4D38]"
              />
            </div>

            {mode !== 'reset' && (
              <div className="space-y-1.5">
                <label htmlFor="password" className="block text-xs font-medium text-[#13221B]">
                  Password
                </label>
                <input
                  id="password"
                  type="password"
                  required
                  minLength={8}
                  autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 8 characters"
                  className="w-full h-11 px-3.5 text-sm bg-white border border-[#DFE6E1] rounded-md text-[#13221B] placeholder:text-[#8B9B92] focus:border-[#1D4D38]"
                />
              </div>
            )}

            {error && (
              <div role="alert" className="p-3 text-xs bg-[#FDF3F2] border border-[#ECC8C5] text-[#8F2820] rounded-md">
                {error}
              </div>
            )}

            {notice && (
              <div role="status" className="p-3 text-xs bg-[#F3F7F5] border border-[#C6DBD0] text-[#143A2A] rounded-md">
                {notice}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full h-11 px-5 bg-[#143A2A] hover:bg-[#1D4D38] disabled:opacity-60 text-white text-sm font-medium rounded-md flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
            >
              <span>
                {busy
                  ? 'Please wait...'
                  : mode === 'register'
                    ? 'Create account & load sample case'
                    : mode === 'login'
                      ? 'Sign in to workspace'
                      : 'Send reset instructions'}
              </span>
              {!busy && <ArrowRight className="w-4 h-4" />}
            </button>
          </form>

          <p className="text-xs text-[#52635A] leading-relaxed">
            Your API keys are managed strictly on the server and are never requested in the browser. Read <span className="font-mono text-[#13221B]">BEGINNER.md</span> for deployment and Supabase setup steps.
          </p>
        </div>
      </div>
    </div>
  );
}
