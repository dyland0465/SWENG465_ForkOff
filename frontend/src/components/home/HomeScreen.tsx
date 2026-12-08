import heroFoodCollage from '../../assets/figma/hero-food-collage.png'
import { Button } from '../ui/Button'
import { GuestGroupsReminder } from '../../features/saved/GuestGroupsReminder'
import './HomeScreen.css'

type HomeScreenProps = {
  onCreateLobby: () => void
  onJoinLobby: () => void
}

export function HomeScreen({ onCreateLobby, onJoinLobby }: HomeScreenProps) {
  return (
    <main id="main-content" className="home-hero" tabIndex={-1}>
      <div className="home-hero__copy">
        <h1 className="home-hero__heading">
          <span>Your group is hungry.</span>
          <span>Your group chat is chaos.</span>
        </h1>
        <p className="home-hero__tagline">Dinner, Decided</p>
        <p className="home-hero__description">
          Shortlist restaurants, vote privately, and decide where to eat.
        </p>
        <div className="home-hero__actions">
          <Button onClick={onCreateLobby}>Create a lobby</Button>
          <Button variant="secondary" onClick={onJoinLobby}>Join with a code</Button>
        </div>
        <GuestGroupsReminder context="home" />
      </div>
      <div className="home-hero__artwork" aria-hidden="true">
        <img
          className="home-hero__illustration"
          src={heroFoodCollage}
          width="2171"
          height="724"
          alt=""
          fetchPriority="high"
        />
      </div>
    </main>
  )
}
