import xml.etree.ElementTree as ET

from legalgraph.sources.render import render

AKN = "http://docs.oasis-open.org/legaldocml/ns/akn/3.0"


def test_an_amendment_note_inside_an_item_number_is_not_part_of_the_text() -> None:
    """Fedlex puts "Eingefügt durch …" notes inside <num>; the quote must hold only the law's words."""
    item = ET.fromstring(
        f'<item xmlns="{AKN}"><num>o.<authorialNote><p>Eingefügt durch Anhang Ziff. 1 des BG'
        " vom 24. März 2006.</p></authorialNote> </num><p>Massenwerbung sendet;</p></item>"
    )
    assert render(item) == "o. Massenwerbung sendet;"
