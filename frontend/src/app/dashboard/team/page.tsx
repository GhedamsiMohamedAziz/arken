'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import {
  ArrowClockwiseIcon,
  CheckCircleIcon,
  CircleNotchIcon,
  CrownIcon,
  EnvelopeSimpleIcon,
  MagnifyingGlassIcon,
  PaperPlaneTiltIcon,
  TrashIcon,
  UsersIcon,
  WarningCircleIcon,
  XIcon,
} from '@phosphor-icons/react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { EmptyCta } from '@/components/empty-cta'
import { Reveal } from '@/components/reveal'
import { useAuth } from '@/lib/auth'
import { teamApi, type TeamInvitation, type TeamMember, type TeamRole } from '@/lib/platform-api'

function formatExpires(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now()
  if (ms <= 0) return 'expired'
  const hours = Math.floor(ms / 3_600_000)
  if (hours < 1) return 'in less than an hour'
  if (hours < 24) return `in ${hours}h`
  return `in ${Math.ceil(hours / 24)}d`
}

function RoleBadge({ role }: { role: TeamRole }) {
  if (role === 'OWNER') {
    return (
      <Badge>
        <CrownIcon weight="fill" />
        Owner
      </Badge>
    )
  }
  return <Badge variant="secondary">{role === 'ADMIN' ? 'Admin' : 'Member'}</Badge>
}

export default function TeamPage() {
  const { user } = useAuth()
  const [members, setMembers] = useState<TeamMember[] | null>(null)
  const [memberQuery, setMemberQuery] = useState('')
  const [invitations, setInvitations] = useState<TeamInvitation[]>([])
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)

  const [inviteOpen, setInviteOpen] = useState(false)
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRole, setInviteRole] = useState<TeamRole>('MEMBER')
  const [inviting, setInviting] = useState(false)
  const [inviteError, setInviteError] = useState<string | null>(null)

  const [removeTarget, setRemoveTarget] = useState<TeamMember | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await teamApi.list()
      setMembers(res.members)
      setInvitations(res.invitations)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load the team.')
    }
  }, [])

  useEffect(() => {
    const kickoff = setTimeout(() => void load(), 0)
    return () => clearTimeout(kickoff)
  }, [load])

  const me = members?.find((m) => m.id === user?.id)
  const isOwner = me?.role === 'OWNER'
  const canManage = me?.role === 'OWNER' || me?.role === 'ADMIN'
  const membersHaveActions =
    canManage && (members ?? []).some((m) => m.id !== user?.id && (m.role !== 'OWNER' || isOwner))

  async function handleInvite(e: FormEvent) {
    e.preventDefault()
    setInviteError(null)
    setInviting(true)
    try {
      await teamApi.invite({ email: inviteEmail.trim(), role: inviteRole })
      setInviteOpen(false)
      setInviteEmail('')
      setInviteRole('MEMBER')
      await load()
    } catch (err) {
      setInviteError(err instanceof Error ? err.message : 'Unable to send the invitation.')
    } finally {
      setInviting(false)
    }
  }

  async function handleRevoke(id: string) {
    setPending(`revoke:${id}`)
    setError(null)
    setNotice(null)
    try {
      await teamApi.revoke(id)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revoke the invitation.')
    } finally {
      setPending(null)
    }
  }

  async function handleResend(inv: TeamInvitation) {
    setPending(`resend:${inv.id}`)
    setError(null)
    setNotice(null)
    try {
      await teamApi.resendInvitation(inv.id)
      setNotice(`Invitation re-sent to ${inv.email}.`)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to resend the invitation.')
    } finally {
      setPending(null)
    }
  }

  async function handleRoleChange(memberId: string, role: TeamRole) {
    setPending(`role:${memberId}`)
    setError(null)
    try {
      await teamApi.updateRole(memberId, role)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to change the role.')
      await load()
    } finally {
      setPending(null)
    }
  }

  async function handleRemove() {
    if (!removeTarget) return
    setPending(`remove:${removeTarget.id}`)
    setError(null)
    try {
      await teamApi.removeMember(removeTarget.id)
      setRemoveTarget(null)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove the member.')
    } finally {
      setPending(null)
    }
  }

  return (
    <Reveal className="space-y-6">
      <div data-reveal className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Team</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            Manage members, roles and pending invitations
          </p>
        </div>
        {canManage && (
          <Button onClick={() => setInviteOpen(true)}>
            <PaperPlaneTiltIcon />
            Invite member
          </Button>
        )}
      </div>

      {error && (
        <Alert variant="destructive" data-reveal>
          <WarningCircleIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {notice && (
        <Alert variant="success" data-reveal>
          <CheckCircleIcon weight="fill" />
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      )}

      <Card data-reveal>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                <UsersIcon className="text-muted-foreground" />
                Members
              </CardTitle>
              <CardDescription>Everyone with access to this organization</CardDescription>
            </div>
            {/* Client-side filter appears once the list is long enough to warrant it. */}
            {members && members.length >= 8 && (
              <div className="relative w-full sm:w-64">
                <MagnifyingGlassIcon className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
                <Input
                  value={memberQuery}
                  onChange={(e) => setMemberQuery(e.target.value)}
                  placeholder="Filter by name or email"
                  aria-label="Filter members"
                  className="pl-8"
                />
              </div>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {members === null ? (
            <div className="space-y-3">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Email</TableHead>
                  <TableHead>Role</TableHead>
                  {canManage && <TableHead className="text-right">Actions</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {members
                  .filter((m) => {
                    const q = memberQuery.trim().toLowerCase()
                    return (
                      !q ||
                      m.name.toLowerCase().includes(q) ||
                      m.email.toLowerCase().includes(q)
                    )
                  })
                  .map((m) => (
                  <TableRow key={m.id}>
                    <TableCell className="font-medium">
                      {m.name}
                      {m.id === user?.id && (
                        <span className="text-muted-foreground ml-1.5 text-xs">(you)</span>
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{m.email}</TableCell>
                    <TableCell>
                      {isOwner && m.id !== user?.id ? (
                        <Select
                          value={m.role}
                          onValueChange={(role) => handleRoleChange(m.id, role as TeamRole)}
                          disabled={pending !== null}
                        >
                          <SelectTrigger size="sm" className="w-32">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="OWNER">Owner</SelectItem>
                            <SelectItem value="ADMIN">Admin</SelectItem>
                            <SelectItem value="MEMBER">Member</SelectItem>
                          </SelectContent>
                        </Select>
                      ) : (
                        <RoleBadge role={m.role} />
                      )}
                    </TableCell>
                    {canManage && (
                      <TableCell>
                        <div className="flex justify-end">
                          {m.id !== user?.id && (m.role !== 'OWNER' || isOwner) && (
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label="Remove member"
                              className="text-destructive hover:text-destructive"
                              disabled={pending !== null}
                              onClick={() => setRemoveTarget(m)}
                            >
                              <TrashIcon />
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card data-reveal>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <EnvelopeSimpleIcon className="text-muted-foreground" />
            Pending invitations
          </CardTitle>
          <CardDescription>Invites that have been sent but not yet accepted</CardDescription>
        </CardHeader>
        <CardContent>
          {members === null ? (
            <Skeleton className="h-12 w-full" />
          ) : invitations.length === 0 ? (
            <p className="text-muted-foreground py-4 text-center text-sm">
              No pending invitations.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Email</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Expires</TableHead>
                  {canManage && <TableHead className="text-right">Actions</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {invitations.map((inv) => (
                  <TableRow key={inv.id}>
                    <TableCell className="font-medium">{inv.email}</TableCell>
                    <TableCell>
                      <RoleBadge role={inv.role} />
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatExpires(inv.expiresAt)}
                    </TableCell>
                    {canManage && (
                      <TableCell>
                        <div className="flex justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={pending !== null}
                            onClick={() => handleResend(inv)}
                          >
                            {pending === `resend:${inv.id}` ? (
                              <CircleNotchIcon className="animate-spin" />
                            ) : (
                              <ArrowClockwiseIcon />
                            )}
                            Resend
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label="Revoke invitation"
                            className="text-destructive hover:text-destructive"
                            disabled={pending !== null}
                            onClick={() => handleRevoke(inv.id)}
                          >
                            {pending === `revoke:${inv.id}` ? (
                              <CircleNotchIcon className="animate-spin" />
                            ) : (
                              <XIcon />
                            )}
                          </Button>
                        </div>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Invite dialog */}
      <Dialog open={inviteOpen} onOpenChange={setInviteOpen}>
        <DialogContent>
          <form onSubmit={handleInvite}>
            <DialogHeader>
              <DialogTitle>Invite member</DialogTitle>
              <DialogDescription>
                Sends an email invitation. The link expires in 7 days.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              {inviteError && (
                <Alert variant="destructive">
                  <WarningCircleIcon />
                  <AlertDescription>{inviteError}</AlertDescription>
                </Alert>
              )}
              <div className="space-y-2">
                <Label htmlFor="invite-email">Email</Label>
                <Input
                  id="invite-email"
                  type="email"
                  placeholder="teammate@example.com"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  required
                  autoFocus
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="invite-role">Role</Label>
                <Select
                  value={inviteRole}
                  onValueChange={(role) => setInviteRole(role as TeamRole)}
                >
                  <SelectTrigger id="invite-role" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {isOwner && <SelectItem value="ADMIN">Admin</SelectItem>}
                    <SelectItem value="MEMBER">Member</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setInviteOpen(false)}
                disabled={inviting}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={inviting || inviteEmail.trim().length === 0}>
                {inviting && <CircleNotchIcon className="animate-spin" />}
                Send invitation
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Remove confirmation */}
      <AlertDialog open={removeTarget !== null} onOpenChange={(o) => !o && setRemoveTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removeTarget?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes {removeTarget?.email} from the team and deletes their workspaces.
              This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleRemove}
              className="bg-destructive text-white hover:bg-destructive/90"
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Reveal>
  )
}
