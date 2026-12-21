import type { Metadata } from "next"
import ExploreClient from "./ExploreClient"

export const metadata: Metadata = {
  title: "Guided map",
  robots: { index: false, follow: false },
}

export default function ExplorePage() {
  return <ExploreClient />
}
