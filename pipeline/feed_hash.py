"""A feed's content, so that the same tables zipped again count as the same feed."""
import hashlib
import io
import zipfile


def content_hash(feed):
    """feed: a path or the zip's bytes. feed_info.txt is left out: some agencies (Island) move its
    dates every day without touching the timetable."""
    h = hashlib.sha256()
    with zipfile.ZipFile(io.BytesIO(feed) if isinstance(feed, bytes) else feed) as z:
        for name in sorted(z.namelist()):
            if name.rsplit("/", 1)[-1] != "feed_info.txt":
                h.update(hashlib.sha256(name.encode()).digest())
                h.update(hashlib.sha256(z.read(name)).digest())
    return h.hexdigest()
