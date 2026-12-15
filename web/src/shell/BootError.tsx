// Shown instead of the shell when the server can't say which features run.

import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@dev-hub/core/ui";

export function BootError({ message }: { message: string }) {
  return (
    <Empty className="h-svh">
      <EmptyHeader>
        <EmptyTitle>dev-hub didn't start</EmptyTitle>
        <EmptyDescription>{message}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={() => window.location.reload()}>Reload</Button>
      </EmptyContent>
    </Empty>
  );
}
