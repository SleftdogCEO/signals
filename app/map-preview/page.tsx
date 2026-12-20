import type { Metadata } from "next"
import MapPreviewClient from "./MapPreviewClient"

export const metadata: Metadata = {
  title: "Network map preview",
  robots: { index: false, follow: false },
}

export default function MapPreviewPage() {
  return <MapPreviewClient />
}
