import { create } from 'zustand';
import { apiRequest, configureApiAuth, requestRefreshToken } from '../api/http';
import type { AuthResponse, PublicUser } from '../types/auth';

interface AuthState {
  // Access token is strictly kept in RAM (Zustand state), never in localStorage or sessionStorage.
  accessToken: string | null;
  user: PublicUser | null;
  isHydrating: boolean;
  isAuthenticated: boolean;
  setSession: (bundle: AuthResponse) => void;
  updateUser: (user: PublicUser) => void;
  clearSession: () => void;
  hydrateSession: () => Promise<void>;
  refreshSession: () => Promise<string | null>;
  login: (username: string, password: string) => Promise<void>;
  register: (username: string, displayName: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  accessToken: null,
  user: null,
  isHydrating: true,
  isAuthenticated: false,

  setSession: (bundle) => {
    set({
      accessToken: bundle.accessToken,
      user: bundle.user,
      isAuthenticated: true,
      isHydrating: false,
    });
  },

  updateUser: (user) => {
    set({ user });
  },

  clearSession: () => {
    set({
      accessToken: null,
      user: null,
      isAuthenticated: false,
      isHydrating: false,
    });
  },

  refreshSession: async () => {
    const bundle = await requestRefreshToken();
    if (!bundle) {
      get().clearSession();
      return null;
    }
    get().setSession(bundle);
    return bundle.accessToken;
  },

  hydrateSession: async () => {
    set({ isHydrating: true });
    await get().refreshSession();
  },

  login: async (username, password) => {
    const bundle = await apiRequest<AuthResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
      skipAuthRetry: true,
    });
    get().setSession(bundle);
  },

  register: async (username, displayName, password) => {
    const bundle = await apiRequest<AuthResponse>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, displayName, password }),
      skipAuthRetry: true,
    });
    get().setSession(bundle);
  },

  logout: async () => {
    try {
      await apiRequest('/api/auth/logout', {
        method: 'POST',
        skipAuthRetry: true,
      });
    } finally {
      get().clearSession();
    }
  },

  logoutAll: async () => {
    try {
      await apiRequest('/api/auth/logout-all', {
        method: 'POST',
      });
    } finally {
      get().clearSession();
    }
  },
}));

configureApiAuth(
  () => useAuthStore.getState().accessToken,
  () => useAuthStore.getState().refreshSession()
);
