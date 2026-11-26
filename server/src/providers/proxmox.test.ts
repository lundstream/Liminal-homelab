// Pure pieces of the Proxmox provider, with what the lab host showed (brief continuation 4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { optionalPrivilegesLine } from './proxmox';

test('a missing optional privilege is named with its own purpose (D-154)', () => {
  assert.equal(optionalPrivilegesLine([]), null);
  // The guide's role on Proxmox VE 9: only VM.Migrate is missing. The line must not claim that
  // guest IP lookup is limited, as it did on the lab host.
  const migrate = optionalPrivilegesLine(['VM.Migrate'])!;
  assert.equal(migrate.warning, true);
  assert.match(migrate.detail, /^Missing VM\.Migrate \(moving guests between the nodes of a cluster; not used on a single node\)$/);
  assert.doesNotMatch(migrate.detail, /IP/);
  const both = optionalPrivilegesLine(['VM.GuestAgent.Audit', 'VM.Migrate'])!;
  assert.match(both.detail, /VM\.GuestAgent\.Audit \(guest IP addresses from the QEMU guest agent, used to link targets to their VMs\); VM\.Migrate/);
});
