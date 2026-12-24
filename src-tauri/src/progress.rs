//! Reads the lines our yt-dlp options print (see `TEMPLATE` and the `--print` options in lib.rs).

/// yt-dlp prints `NA` for fields it doesn't know.
pub const TEMPLATE: &str = "RGPROG|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.fragment_index)s|%(progress.fragment_count)s|%(progress._speed_str)s|%(progress._eta_str)s";

#[derive(Debug, PartialEq)]
pub enum Line {
    Progress {
        percent: Option<f64>,
        speed: Option<String>,
        eta: Option<String>,
    },
    Title(String),
    Processing,
    File(String),
}

fn num(s: &str) -> Option<f64> {
    s.trim().parse::<f64>().ok().filter(|n| n.is_finite())
}

fn text(s: &str) -> Option<String> {
    let t = s.trim();
    (!t.is_empty() && t != "NA" && !t.starts_with("Unknown")).then(|| t.to_string())
}

pub fn parse(line: &str) -> Option<Line> {
    let line = line.trim_end();
    // The progress template can be preceded by a carriage-return redraw on some terminals.
    let line = line.rsplit('\r').next().unwrap_or(line);
    if let Some(rest) = line.strip_prefix("RGPROG|") {
        let f: Vec<&str> = rest.split('|').collect();
        if f.len() < 7 {
            return None;
        }
        let done = num(f[0]);
        let total = num(f[1]).or_else(|| num(f[2]));
        let percent = match (done, total) {
            (Some(d), Some(t)) if t > 0.0 => Some((d / t * 100.0).clamp(0.0, 100.0)),
            _ => match (num(f[3]), num(f[4])) {
                (Some(i), Some(n)) if n > 0.0 => Some((i / n * 100.0).clamp(0.0, 100.0)),
                _ => None,
            },
        };
        return Some(Line::Progress {
            percent: percent.map(|p| (p * 10.0).round() / 10.0),
            speed: text(f[5]),
            eta: text(f[6]),
        });
    }
    if let Some(t) = line.strip_prefix("RGTITLE|") {
        return Some(Line::Title(t.to_string()));
    }
    if line.starts_with("RGPOST|") {
        return Some(Line::Processing);
    }
    line.strip_prefix("RGFILE|")
        .map(|f| Line::File(f.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bytes_progress() {
        assert_eq!(
            parse("RGPROG|500|1000|NA|NA|NA|  2.00MiB/s|00:03"),
            Some(Line::Progress {
                percent: Some(50.0),
                speed: Some("2.00MiB/s".into()),
                eta: Some("00:03".into())
            })
        );
    }

    #[test]
    fn estimate_and_fragments() {
        let Some(Line::Progress { percent, .. }) = parse("RGPROG|250|NA|1000|NA|NA|NA|NA") else {
            panic!()
        };
        assert_eq!(percent, Some(25.0));
        let Some(Line::Progress { percent, speed, .. }) =
            parse("RGPROG|NA|NA|NA|3|12|Unknown B/s|NA")
        else {
            panic!()
        };
        assert_eq!(percent, Some(25.0));
        assert_eq!(speed, None);
    }

    #[test]
    fn other_lines() {
        assert_eq!(parse("RGTITLE|A | B"), Some(Line::Title("A | B".into())));
        assert_eq!(parse("RGPOST|x"), Some(Line::Processing));
        assert_eq!(
            parse("RGFILE|/a/b.mp4"),
            Some(Line::File("/a/b.mp4".into()))
        );
        assert_eq!(parse("[download] Destination: x"), None);
    }
}
