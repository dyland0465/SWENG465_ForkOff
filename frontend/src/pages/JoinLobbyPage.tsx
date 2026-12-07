import { useAuth } from '../features/auth/useAuth'
import { generatePath, useNavigate } from 'react-router'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { Button } from '../components/ui/Button'
import { TextInput } from '../components/ui/FormField'
import { useLobbyForm } from '../components/lobby/useLobbyForm'
import { validateCode, validateDisplayName } from '../components/lobby/lobbyForm'
import { paths } from '../routes/paths'
import './LobbyForms.css'

export function JoinLobbyPage() {
  const navigate = useNavigate()
  const { user, loading } = useAuth()
  const { values, errors, setValue, onBlur, validate } = useLobbyForm(
    { code: '', displayName: '' },
    { code: validateCode, displayName: value => user ? undefined : validateDisplayName(value) },
  )
  const [status, setStatus] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [hasJoined, setHasJoined] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(event.currentTarget)) {
      setStatus('Check the highlighted fields before continuing.')
      return
    }

    setIsSubmitting(true)
    setStatus(user ? `Joining as ${user.username}…` : 'Joining as a guest…')
    try {
      const response = await fetch(`/api/lobbies/${encodeURIComponent(values.code.trim().toUpperCase())}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(user ? {} : { displayName: values.displayName.trim() }),
      })
      const result = await response.json().catch(() => ({})) as {
        message?: string
        lobby?: { id?: string; name?: string; lobbyCode?: string }
      }

      if (!response.ok) {
        throw new Error(result.message || 'Could not join the lobby.')
      }

      if (!result.lobby?.id) throw new Error('The server did not return a lobby ID.')
      setHasJoined(true)
      navigate(generatePath(paths.lobby, { lobbyId: result.lobby.id }))
      setStatus(`Joined ${result.lobby?.name ?? 'the lobby'}.`)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not join the lobby. Please try again.')
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <main id="main-content" className="lobby-form-page lobby-form-page--join" tabIndex={-1}>
      <div className="join-lobby lobby-panel">
        <h1 className="text-heading-h2">Join a lobby</h1>
        <form className="join-lobby__form" noValidate onSubmit={submit} onChange={() => { setStatus(''); setHasJoined(false) }}>
          <TextInput label="Invitation code" name="code" required autoCapitalize="characters" autoComplete="off" spellCheck={false} placeholder="Six letters or numbers" value={values.code} error={errors.code} onChange={event => setValue('code', event.target.value.toUpperCase())} onBlur={() => onBlur('code')} />
          {!user && <TextInput label="Display name" name="displayName" required autoComplete="nickname" placeholder="Your name" value={values.displayName} error={errors.displayName} onChange={event => setValue('displayName', event.target.value)} onBlur={() => onBlur('displayName')} />}
          <Button type="submit" disabled={loading || isSubmitting || hasJoined} aria-describedby="join-backend-note">
            {isSubmitting ? 'Joining…' : hasJoined ? 'Joined' : user ? 'Join lobby' : 'Join as guest'}
          </Button>
          <p id="join-backend-note" className="lobby-form-note">{user ? 'Your account username is shown to the crew.' : 'No account needed. Your display name is shown to the crew.'}</p>
          <p className="lobby-form-status" role="status">{status}</p>
        </form>
        <p className="join-lobby__help">Need a code? Ask your host.</p>
      </div>
    </main>
  )
}
