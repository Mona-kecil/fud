import { withAuth } from "@workos-inc/authkit-nextjs";
import { Dashboard } from "./dashboard";
import { Providers } from "./providers";
import { SignedOutView } from "./signed-out";

export default async function Home() {
  const { user } = await withAuth();
  if (user) {
    return (
      <Providers>
        <Dashboard workosUserId={user.id} />
      </Providers>
    );
  }
  return <SignedOutView />;
}
