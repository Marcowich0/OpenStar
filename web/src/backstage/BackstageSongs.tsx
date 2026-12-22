// Backstage's Songs and Profiles sections: the Admin area's own
// (`admin/Songs.tsx`, `admin/Profiles.tsx`), drawn larger (`zoom`) so their
// admin-sized text reads at Stage scale, as the Downloads page is
// (`stage/overlays/DownloadsOverlay.tsx`). Nothing here navigates: the Timing
// editor is a desktop page of the Admin area, so a Song's Timing button
// leaves the Stage through `adminEntry.ts`, which marks the tab so the way
// back is plain.

import { useOpenAdmin } from "../adminEntry";
import { Profiles } from "../admin/Profiles";
import { Songs } from "../admin/Songs";
import { useStageFrame } from "../stage/frame/stageFrameContext";

/** The section's width, less the rail, as about 1150 CSS px. */
const STAGE_ZOOM = 1.22;

export function BackstageSongs() {
  const { store, fixSong } = useStageFrame();
  const openAdmin = useOpenAdmin();
  return (
    <div style={{ zoom: STAGE_ZOOM }}>
      <Songs
        // The song browser's Fix opens the section on its Song.
        key={fixSong?.id ?? "all"}
        store={store}
        showTitle={false}
        split
        {...(fixSong ? { initialSong: fixSong.id } : {})}
        openTiming={(song) => {
          openAdmin({ kind: "timing", song });
        }}
      />
    </div>
  );
}

export function BackstageProfiles() {
  const { store } = useStageFrame();
  return (
    <div style={{ zoom: STAGE_ZOOM }}>
      <Profiles store={store} showTitle={false} split />
    </div>
  );
}
