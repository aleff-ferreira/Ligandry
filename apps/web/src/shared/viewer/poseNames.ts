// How a docked pose is named in a sentence (the tooltip, the live region). The id the page gives a pose is an opaque key (a hash
// of the run, the engine and the molecule, then the pose number): nobody can say it aloud, and nobody should have to. What a
// person can read is the pose's label ("rank 1"). Two poses can carry the same label (the main pose and the comparison pose
// of another engine are both "rank 1"), and a name two poses share names neither of them, so equal labels are told apart by
// the engine and, where the engine does not help either, by the place of the pose in the list.
import { formatCount } from '../lib';
import { copy } from '../messages';

export interface NamedPose {
  id: string;
  label: string;
  /** The engine that made the pose, as the API names it. */
  engine?: string;
}

/**
 * The name of each pose, by id. A pose keeps its label when no other pose has it; poses that share a label take the name of
 * their engine after it (`rank 1 (GNINA)`), and poses that still share a name are numbered in the order given (`ref (2)`).
 * A pose with no label at all is named by its id: an odd name is better than a sentence with a hole in it.
 */
export function poseNames(poses: readonly NamedPose[], engineName: (engine: string) => string): Map<string, string> {
  const names = new Map<string, string>();
  const sharing = new Map<string, NamedPose[]>();
  for (const pose of poses) {
    const label = pose.label.trim() || pose.id;
    const group = sharing.get(label);
    if (group) group.push(pose);
    else sharing.set(label, [pose]);
  }
  for (const [label, group] of sharing) {
    if (group.length === 1) {
      names.set(group[0]!.id, label);
      continue;
    }
    const told = group.map((pose) => ({ pose, name: pose.engine ? copy('ui.viewer.pose_name_engine', { label, engine: engineName(pose.engine) }) : label }));
    const held = new Map<string, number>();
    for (const { name } of told) held.set(name, (held.get(name) ?? 0) + 1);
    const taken = new Map<string, number>();
    for (const { pose, name } of told) {
      if (held.get(name) === 1) {
        names.set(pose.id, name);
        continue;
      }
      const n = (taken.get(name) ?? 0) + 1;
      taken.set(name, n);
      names.set(pose.id, copy('ui.viewer.pose_name_nth', { label: name, n: formatCount(n) }));
    }
  }
  return names;
}
