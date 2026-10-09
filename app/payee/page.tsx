import { withAuth } from "@workos-inc/authkit-nextjs";
import { Dashboard } from "../dashboard";
import { Providers } from "../providers";
import { SignedOutView } from "../signed-out";

export default async function Payee() {
  const { user } = await withAuth();
  return user ? (
    <Providers>
      <Dashboard workosUserId={user.id} view="payee" />
    </Providers>
  ) : (
    <SignedOutView />
  );
}
