-- Restore the user's expected default: 1x multiplier, preserving each boss's configured base interval.
update public.bosses
set respawn_multiplier = 1,
    respawn_hours = base_respawn_hours,
    updated_at = now()
where base_respawn_hours is not null
  and base_respawn_hours > 0
  and (respawn_multiplier is distinct from 1
       or respawn_hours is distinct from base_respawn_hours);
