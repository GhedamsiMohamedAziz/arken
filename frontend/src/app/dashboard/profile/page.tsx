'use client'

import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import {
  CalendarBlankIcon,
  CameraIcon,
  CheckCircleIcon,
  CircleNotchIcon,
  EnvelopeSimpleIcon,
  TrashIcon,
  UploadSimpleIcon,
  WarningCircleIcon,
  XIcon,
} from '@phosphor-icons/react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Reveal } from '@/components/reveal'
import { useAuth } from '@/lib/auth'

const ACCEPTED_IMAGES = 'image/jpeg,image/png,image/webp,image/gif'

function initialsOf(name: string | undefined): string {
  return (name ?? '?')
    .split(' ')
    .map((part) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase()
}

export default function ProfilePage() {
  const { user, updateProfile, uploadImage, removeImage } = useAuth()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [title, setTitle] = useState('')
  const [bio, setBio] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState<'avatar' | 'cover' | null>(null)
  const avatarInputRef = useRef<HTMLInputElement>(null)
  const coverInputRef = useRef<HTMLInputElement>(null)

  async function handleFileChange(kind: 'avatar' | 'cover', e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = '' // allow re-selecting the same file
    if (!file) return
    setError(null)
    if (file.size > 8 * 1024 * 1024) {
      setError('Image must be smaller than 8 MB.')
      return
    }
    setUploading(kind)
    try {
      await uploadImage(kind, file)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to upload image.')
    } finally {
      setUploading(null)
    }
  }

  async function handleRemoveImage(kind: 'avatar' | 'cover') {
    setError(null)
    setUploading(kind)
    try {
      await removeImage(kind)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove image.')
    } finally {
      setUploading(null)
    }
  }

  useEffect(() => {
    if (user) {
      setName(user.name)
      setEmail(user.email)
      setTitle(user.title)
      setBio(user.bio)
    }
  }, [user])

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setSaved(false)
    setSaving(true)
    try {
      await updateProfile({ name, email, title, bio })
      setSaved(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save profile.')
    } finally {
      setSaving(false)
    }
  }

  const dirty =
    user !== null &&
    (name !== user.name || email !== user.email || title !== user.title || bio !== user.bio)

  const memberSince = user
    ? new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(
        new Date(user.createdAt),
      )
    : ''

  return (
    <Reveal className="mx-auto w-full max-w-2xl space-y-6">
      <div data-reveal>
        <h1 className="text-2xl font-semibold tracking-tight">Profile</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Manage how you appear across Arken
        </p>
      </div>

      {/* Hidden file pickers */}
      <input
        ref={avatarInputRef}
        type="file"
        accept={ACCEPTED_IMAGES}
        className="hidden"
        onChange={(e) => handleFileChange('avatar', e)}
      />
      <input
        ref={coverInputRef}
        type="file"
        accept={ACCEPTED_IMAGES}
        className="hidden"
        onChange={(e) => handleFileChange('cover', e)}
      />

      {/* Identity card with uploadable cover + avatar */}
      <Card data-reveal className="overflow-hidden pt-0">
        <div className="group relative h-24">
          {user?.coverUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={user.coverUrl}
              alt="Profile cover"
              className="h-24 w-full object-cover"
            />
          ) : (
            <div className="h-24 bg-gradient-to-r from-blue-600 via-blue-500 to-sky-400" />
          )}
          <div className="absolute top-2 right-2 flex gap-1.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
            <Button
              size="xs"
              type="button"
              className="border-0 bg-black/40 text-white backdrop-blur-sm hover:bg-black/60"
              onClick={() => coverInputRef.current?.click()}
              disabled={uploading !== null}
            >
              {uploading === 'cover' ? (
                <CircleNotchIcon className="animate-spin" />
              ) : (
                <CameraIcon />
              )}
              Change cover
            </Button>
            {user?.coverUrl && (
              <Button
                size="icon-xs"
                type="button"
                aria-label="Remove cover"
                className="border-0 bg-black/40 text-white backdrop-blur-sm hover:bg-black/60"
                onClick={() => handleRemoveImage('cover')}
                disabled={uploading !== null}
              >
                <XIcon />
              </Button>
            )}
          </div>
        </div>
        <CardContent className="-mt-10">
          <div className="flex flex-wrap items-end gap-4">
            <div className="relative">
              <Avatar className="border-card size-20 border-4 shadow-md">
                {user?.avatarUrl && <AvatarImage src={user.avatarUrl} alt={user.name} />}
                <AvatarFallback className="bg-primary/10 text-primary text-2xl font-semibold">
                  {uploading === 'avatar' ? (
                    <CircleNotchIcon className="animate-spin" />
                  ) : (
                    initialsOf(user?.name)
                  )}
                </AvatarFallback>
              </Avatar>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="Change profile photo"
                    className="bg-primary text-primary-foreground border-card hover:bg-primary/90 absolute right-0 bottom-0 z-10 flex size-7 items-center justify-center rounded-full border-2 transition-colors"
                  >
                    <CameraIcon className="size-3.5" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onSelect={() => avatarInputRef.current?.click()}>
                    <UploadSimpleIcon />
                    Upload photo
                  </DropdownMenuItem>
                  {user?.avatarUrl && (
                    <DropdownMenuItem
                      variant="destructive"
                      onSelect={() => handleRemoveImage('avatar')}
                    >
                      <TrashIcon />
                      Remove photo
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <div className="min-w-0 flex-1 pb-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-lg font-semibold">{user?.name}</h2>
                {user?.title && <Badge variant="secondary">{user.title}</Badge>}
              </div>
              <div className="text-muted-foreground mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                <span className="inline-flex items-center gap-1.5">
                  <EnvelopeSimpleIcon className="size-4" />
                  {user?.email}
                </span>
                {memberSince && (
                  <span className="inline-flex items-center gap-1.5">
                    <CalendarBlankIcon className="size-4" />
                    Member since {memberSince}
                  </span>
                )}
              </div>
            </div>
          </div>
          {user?.bio && (
            <p className="text-muted-foreground mt-4 text-sm leading-relaxed">{user.bio}</p>
          )}
        </CardContent>
      </Card>

      <Card data-reveal>
        <CardHeader>
          <CardTitle className="text-base">Personal information</CardTitle>
          <CardDescription>
            This information is visible to your teammates.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-5">
            {error && (
              <Alert variant="destructive">
                <WarningCircleIcon />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            {saved && (
              <Alert className="border-emerald-500/30 text-emerald-700 dark:text-emerald-400 [&>svg]:text-emerald-600 dark:[&>svg]:text-emerald-400">
                <CheckCircleIcon weight="fill" />
                <AlertDescription className="text-inherit">
                  Profile updated.
                </AlertDescription>
              </Alert>
            )}

            <div className="grid gap-5 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="name">Full name</Label>
                <Input
                  id="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  minLength={2}
                  autoComplete="name"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="title">Job title</Label>
                <Input
                  id="title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Product Designer"
                  maxLength={100}
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                autoComplete="email"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-baseline justify-between">
                <Label htmlFor="bio">Bio</Label>
                <span className="text-muted-foreground text-xs tabular-nums">
                  {bio.length}/500
                </span>
              </div>
              <Textarea
                id="bio"
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                placeholder="A few words about yourself…"
                maxLength={500}
                rows={4}
              />
            </div>

            <div className="flex justify-end">
              <Button type="submit" disabled={saving || !dirty}>
                {saving && <CircleNotchIcon className="animate-spin" />}
                Save changes
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </Reveal>
  )
}
