F=/tmp/claude-0/s/197255192331/scratchpad/film; cd $F
(node town60.mjs $F s1; node town60.mjs $F s3) & (node town60.mjs $F s2) & (node town60.mjs $F s4) & wait
