package agentmod

// Ported directly from rdev/internal/server/agent_magic.go.
// Magic keywords: standalone lowercase trigger words in user prose opt the turn
// into specialized behavior ("ultrathink" -> high reasoning effort).

import "regexp"

var ultrathinkRe = regexp.MustCompile(`(?i)\bultrathink\b`)

func magicTurnEffort(text string) string {
	if ultrathinkRe.MatchString(stripCodeSpans(text)) {
		return "high"
	}
	return ""
}

func stripCodeSpans(s string) string {
	var out []byte
	i := 0
	for i < len(s) {
		if s[i] == '`' {
			run := 1
			for i+run < len(s) && s[i+run] == '`' {
				run++
			}
			fence := s[i : i+run]
			end := -1
			for j := i + run; j+run <= len(s); j++ {
				if s[j] == '`' && s[j:j+run] == fence {
					end = j + run
					break
				}
			}
			if end < 0 {
				if run >= 3 {
					return string(out)
				}
				out = append(out, s[i:i+run]...)
				i += run
				continue
			}
			i = end
			continue
		}
		out = append(out, s[i])
		i++
	}
	return string(out)
}
