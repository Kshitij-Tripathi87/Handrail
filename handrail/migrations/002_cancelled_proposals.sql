ALTER TABLE proposals DROP CONSTRAINT IF EXISTS proposals_state_check;
ALTER TABLE proposals ADD CONSTRAINT proposals_state_check CHECK (state IN (
    'proposed','previewed','awaiting_approval','approved','rejected','executing',
    'applied','conflicted','failed','expired','undo_requested','undone','undo_conflicted',
    'cancelled'
));
