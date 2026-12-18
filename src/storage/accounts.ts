import type { Account, MemberSummary, PlayerHistory } from '../shared/api.ts'
import type { Person } from '../shared/protocol.ts'

export type NewSession = { hash: string; expires: number }
type Credentials = { id: string; password: string }
type PasswordChange = { password: string; recovery: string }

type Registration = Credentials & {
  username: string
  name: string
  avatar: string
  recovery: string
  invite: string | null
  session: NewSession
}
type RegistrationResult = { table: string | null } | 'alreadySetUp' | 'usedInvite' | 'usernameTaken'

export type SecurityChange =
  | { action: 'delete' }
  | { action: 'revoke'; session: NewSession }
  | { action: 'password'; session: NewSession; credentials: PasswordChange }
type SecurityResult = 'ok' | 'signInAgain' | 'deleteOwner' | { title: string }

export interface AccountStore {
  session(hash: string): Promise<Account | undefined>
  needsSetup(): Promise<boolean>
  validInvite(hash: string): Promise<boolean>
  register(account: Registration): Promise<RegistrationResult>
  credentials(username: string): Promise<Credentials | undefined>
  login(verified: Credentials, session: NewSession): Promise<boolean>
  recover(username: string, recovery: string, change: PasswordChange, session: NewSession): Promise<string | undefined>
  logout(hash: string): Promise<void>
  updateProfile(person: Person): Promise<void>
  updateSecurity(verified: Credentials, sessionHash: string, change: SecurityChange): Promise<SecurityResult>
  invite(issuer: string, table: string | null, hash: string, expires: number): Promise<boolean>
  history(user: string): Promise<PlayerHistory>
  members(): Promise<MemberSummary[]>
  setBanned(id: string, banned: boolean): Promise<boolean>
}
