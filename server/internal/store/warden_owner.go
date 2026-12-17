package store

import "database/sql"

// Owner enrollment is offline only. Missing, stale or cross-guild approvals
// must flow through the normal revocation path before renewing leases.
func filterOwnerGrants(tx *sql.Tx, grants []WardenGrant, active map[string]WardenGrant) error {
	for _, g := range grants {
		active[g.Discord] = g
	}
	rows, err := tx.Query(`SELECT w.discord_id,w.roblox_id,w.claim,COALESCE(v.guild_id,'')
 FROM warden_accounts w JOIN accounts a ON a.id=w.account_id
 LEFT JOIN warden_verified_owner v ON v.account_id=w.account_id
 WHERE a.role='admin' OR w.account_id IN (SELECT account_id FROM warden_owner)`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var discord, claim, guild string
		var roblox int64
		if err := rows.Scan(&discord, &roblox, &claim, &guild); err != nil {
			return err
		}
		g := active[discord]
		if guild == "" || g.Guild != guild || g.Roblox != roblox || (g.Claim != claim && !g.Approved) {
			delete(active, discord)
		}
	}
	return rows.Err()
}
