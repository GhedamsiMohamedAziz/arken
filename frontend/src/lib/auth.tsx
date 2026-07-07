'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { api, type Preferences, type User } from './api'

interface AuthContextValue {
  user: User | null
  loading: boolean
  login: (email: string, password: string) => Promise<void>
  register: (
    name: string,
    email: string,
    password: string,
    organization?: string,
  ) => Promise<void>
  updateProfile: (fields: {
    name?: string
    email?: string
    title?: string
    bio?: string
  }) => Promise<void>
  updatePreferences: (prefs: Partial<Preferences>) => Promise<void>
  uploadImage: (kind: 'avatar' | 'cover', file: File) => Promise<void>
  removeImage: (kind: 'avatar' | 'cover') => Promise<void>
  deleteAccount: () => Promise<void>
  logout: () => void
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)

  // Restore the session from a stored token on first load.
  useEffect(() => {
    if (!localStorage.getItem('token')) {
      setLoading(false)
      return
    }
    api
      .me()
      .then(({ user }) => setUser(user))
      .catch(() => localStorage.removeItem('token'))
      .finally(() => setLoading(false))
  }, [])

  const login = useCallback(async (email: string, password: string) => {
    const { token, user } = await api.login(email, password)
    localStorage.setItem('token', token)
    setUser(user)
  }, [])

  const register = useCallback(
    async (name: string, email: string, password: string, organization?: string) => {
      const { token, user } = await api.register(name, email, password, organization)
      localStorage.setItem('token', token)
      setUser(user)
    },
    [],
  )

  const updateProfile = useCallback(
    async (fields: { name?: string; email?: string; title?: string; bio?: string }) => {
      const { user } = await api.updateProfile(fields)
      setUser(user)
    },
    [],
  )

  const updatePreferences = useCallback(async (prefs: Partial<Preferences>) => {
    const { user } = await api.updatePreferences(prefs)
    setUser(user)
  }, [])

  const uploadImage = useCallback(async (kind: 'avatar' | 'cover', file: File) => {
    const { user } = await api.uploadImage(kind, file)
    setUser(user)
  }, [])

  const removeImage = useCallback(async (kind: 'avatar' | 'cover') => {
    const { user } = await api.removeImage(kind)
    setUser(user)
  }, [])

  const logout = useCallback(() => {
    localStorage.removeItem('token')
    setUser(null)
  }, [])

  const deleteAccount = useCallback(async () => {
    await api.deleteAccount()
    localStorage.removeItem('token')
    setUser(null)
  }, [])

  const value = useMemo(
    () => ({
      user,
      loading,
      login,
      register,
      updateProfile,
      updatePreferences,
      uploadImage,
      removeImage,
      deleteAccount,
      logout,
    }),
    [
      user,
      loading,
      login,
      register,
      updateProfile,
      updatePreferences,
      uploadImage,
      removeImage,
      deleteAccount,
      logout,
    ],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider')
  return ctx
}
