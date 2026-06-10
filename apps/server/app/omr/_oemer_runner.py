"""Subprocess entry point for oemer with compatibility shims/patches.

We run oemer in its own process (preserving the isolation ``OemerEngine`` relies
on) through this shim so we can fix up two things before oemer executes, *without
modifying oemer's installed files*:

1. **NumPy alias shim.** oemer 0.1.5 still uses ``np.int`` (in staffline_extraction
   / symbol_extraction), an alias NumPy removed in 1.24+. We can't pin NumPy down
   without breaking onnxruntime/opencv/scipy, so we restore the removed builtin
   aliases here.
2. **Non-fatal key-accidental grouping** (see ``_patch_gen_sfns``). oemer aborts the
   whole page if a detected key-signature accidental lands nearest a notehead in a
   different group/track; we degrade that to "skip the accidental" instead.

Invoked as:  python _oemer_runner.py <image> -o <out_dir>
(args are forwarded verbatim to oemer's CLI entry point).
"""

import numpy as np

# oemer 0.1.5 only uses the removed np.int alias; shim just that (plus float/bool
# defensively). We deliberately skip np.object/np.str/np.complex — merely probing
# those names triggers NumPy FutureWarnings that clutter the logs.
for _name, _builtin in (("int", int), ("float", float), ("bool", bool)):
    if not hasattr(np, _name):
        setattr(np, _name, _builtin)


def _patch_gen_sfns() -> None:
    """Make oemer's accidental-to-note binding non-fatal.

    ``symbol_extraction.gen_sfns`` raises ``SfnNoteGroupMismatch`` /
    ``SfnNoteTrackMismatch`` — killing the entire conversion — when a detected
    key-signature accidental happens to be nearest a notehead in a different
    group/track. That is an over-strict assertion on a mere detection glitch.

    We replace it with a tolerant copy of oemer's own logic that binds the
    accidental to the note only when track AND group agree, and otherwise just
    leaves the accidental unbound (``is_key`` stays ``None``; such sfns are inert
    downstream — ``build_system`` only treats ``note_id is None`` sfns as key
    candidates). Worst case a single note loses one accidental, which our
    validators flag for the review step — strictly better than a dead page.

    Best-effort: if oemer's internals ever change shape, we leave it stock.
    """
    try:
        from oemer import symbol_extraction as se
    except Exception:  # pragma: no cover - oemer missing/renamed
        return

    name_type_map = {
        "sharp": se.SfnType.SHARP,
        "flat": se.SfnType.FLAT,
        "natural": se.SfnType.NATURAL,
    }

    def tolerant_gen_sfns(bboxes, labels):
        note_id_map = se.layers.get_layer("note_id")
        notes = se.layers.get_layer("notes")
        sfns = []
        for box, label in zip(bboxes, labels):
            st1, _ = se.find_closest_staffs(*se.get_center(box))
            ss = se.Sfn()
            ss.bbox = box
            ss.label = name_type_map[label]
            ss.note_id = se.get_nearby_note_id(box, note_id_map)
            ss.track = st1.track
            ss.group = st1.group
            if ss.note_id is not None:
                note = notes[ss.note_id]
                # oemer raises on a track/group mismatch here; we skip instead.
                if ss.track == note.track and ss.group == note.group:
                    notes[ss.note_id].sfn = ss.label
                    ss.is_key = False
            sfns.append(ss)
        return sfns

    se.gen_sfns = tolerant_gen_sfns


_patch_gen_sfns()

from oemer.ete import main  # noqa: E402  (must follow the shims/patches above)

if __name__ == "__main__":
    main()
