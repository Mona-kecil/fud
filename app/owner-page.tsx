import { withAuth } from "@workos-inc/authkit-nextjs";
import { cookies } from "next/headers";
import { Dashboard } from "./dashboard";
import { Providers } from "./providers";
import { SignedOutView } from "./signed-out";

/** Every screen is the same app; the URL picks the screen after hydration. */
export async function OwnerPage() {
  const { user } = await withAuth();
  if (!user) return <SignedOutView />;
  // The cookie lets the first paint use the Groups view this device chose.
  const initialView = (await cookies()).get("nota.view")?.value;
  return (
    <Providers>
      <Dashboard workosUserId={user.id} initialView={initialView} />
    </Providers>
  );
}
