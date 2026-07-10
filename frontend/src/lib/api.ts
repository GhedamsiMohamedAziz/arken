export interface Preferences {
  emailNotifications: boolean
  productUpdates: boolean
  weeklyDigest: boolean
}

export interface User {
  id: string
  name: string
  email: string
  title: string
  bio: string
  avatarUrl: string
  coverUrl: string
  preferences: Preferences
  createdAt: string
  isPlatformAdmin?: boolean
  /** Tenant role — OWNER may rename the org; OWNER/ADMIN gate other mutations. */
  role?: 'OWNER' | 'ADMIN' | 'MEMBER'
  // null until the address is confirmed; ISO string once verified.
  emailVerifiedAt?: string | null
  // A requested email change awaiting confirmation on the new address.
  pendingEmail?: string | null
}

export interface AuthResponse {
  token: string
  user: User
}

export interface Notification {
  id: string
  title: string
  body: string
  read: boolean
  createdAt: string
}

export class ApiError extends Error {
  status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null

  // FormData sets its own multipart Content-Type (with boundary)
  const isFormData = options.body instanceof FormData

  let res: Response
  try {
    res = await fetch(path, {
      ...options,
      // Send the httpOnly `session` cookie on every API call. The Bearer header
      // is kept for the transition: legacy sessions still carry a localStorage
      // token, and the backend upgrades them to a cookie on first use.
      credentials: 'include',
      headers: {
        ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...options.headers,
      },
    })
  } catch {
    throw new ApiError('Cannot reach the server. Check your connection and try again.', 0)
  }

  const body = await res.json().catch(() => null)
  if (!res.ok) {
    // Error envelope is { error: { code, message, fields? } }; legacy routes may
    // still send { error: string }. Anything else with a 5xx means the request
    // never reached the API (e.g. backend not running).
    const raw = body?.error
    let message =
      (typeof raw === 'string' ? raw : raw?.message) ??
      (res.status >= 500
        ? 'Something went wrong on our end. Please try again in a moment.'
        : 'Something went wrong. Please try again.')
    // Surface field-level validation reasons (422) so the user knows WHAT to fix.
    const fields = raw?.fields as Array<{ path?: string; message: string }> | undefined
    if (Array.isArray(fields) && fields.length > 0) {
      message = fields.map((f) => f.message).join(' ')
    }
    throw new ApiError(message, res.status)
  }
  return body as T
}

export { request }

export const api = {
  register(
    name: string,
    email: string,
    password: string,
    organization?: string,
  ): Promise<AuthResponse> {
    return request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ name, email, password, organization }),
    })
  },

  login(email: string, password: string): Promise<AuthResponse> {
    return request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    })
  },

  // Clears the httpOnly session cookie server-side. Idempotent.
  logout(): Promise<{ message: string }> {
    return request('/api/auth/logout', { method: 'POST' })
  },

  forgotPassword(email: string): Promise<{ message: string }> {
    return request('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    })
  },

  resetPassword(token: string, password: string): Promise<{ message: string }> {
    return request('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, password }),
    })
  },

  verifyEmail(token: string): Promise<{ user: User }> {
    return request('/api/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ token }),
    })
  },

  verifyEmailChange(token: string): Promise<{ user: User }> {
    return request('/api/auth/verify-email-change', {
      method: 'POST',
      body: JSON.stringify({ token }),
    })
  },

  resendVerification(): Promise<{ message: string }> {
    return request('/api/auth/resend-verification', { method: 'POST' })
  },

  me(): Promise<{ user: User }> {
    return request('/api/auth/me')
  },

  updateProfile(fields: {
    name?: string
    email?: string
    title?: string
    bio?: string
  }): Promise<{ user: User }> {
    return request('/api/auth/me', {
      method: 'PATCH',
      body: JSON.stringify(fields),
    })
  },

  updatePreferences(prefs: Partial<Preferences>): Promise<{ user: User }> {
    return request('/api/auth/me/preferences', {
      method: 'PATCH',
      body: JSON.stringify(prefs),
    })
  },

  deleteAccount(): Promise<{ message: string }> {
    return request('/api/auth/me', { method: 'DELETE' })
  },

  uploadImage(kind: 'avatar' | 'cover', file: File): Promise<{ user: User }> {
    const form = new FormData()
    form.append('file', file)
    return request(`/api/auth/me/${kind}`, { method: 'POST', body: form })
  },

  removeImage(kind: 'avatar' | 'cover'): Promise<{ user: User }> {
    return request(`/api/auth/me/${kind}`, { method: 'DELETE' })
  },

  changePassword(currentPassword: string, newPassword: string): Promise<{ message: string }> {
    return request('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    })
  },

  notifications(): Promise<{ notifications: Notification[]; unread: number }> {
    return request('/api/notifications')
  },

  markNotificationsRead(): Promise<{ message: string }> {
    return request('/api/notifications/read', { method: 'POST' })
  },
}
