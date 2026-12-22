"""Finding and parsing the Turtle files of the graph and the ontology."""

from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

import pyoxigraph as ox
from rdflib import BNode, Graph, Literal, URIRef
from rdflib.term import Node

from legalgraph import PREFIXES

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_DATA_DIR = REPO_ROOT / "data"
DEFAULT_ONTOLOGY_DIR = REPO_ROOT / "ontology"


@dataclass
class ParseError:
    path: Path
    message: str


def turtle_files(directory: Path) -> list[Path]:
    return sorted(directory.rglob("*.ttl"))


def new_graph() -> Graph:
    graph = Graph()
    for prefix, namespace in PREFIXES.items():
        graph.bind(prefix, namespace)
    return graph


XSD_STRING = "http://www.w3.org/2001/XMLSchema#string"


def rdflib_term(term: ox.NamedNode | ox.BlankNode | ox.Literal | ox.Triple | ox.DefaultGraph) -> Node:
    """An Oxigraph term as rdflib's: plain strings without a datatype, as rdflib parses them."""
    if isinstance(term, ox.NamedNode):
        return URIRef(term.value)
    if isinstance(term, ox.BlankNode):
        return BNode(term.value)
    if isinstance(term, ox.Literal):
        if term.language:
            return Literal(term.value, lang=term.language)
        datatype = term.datatype.value
        return Literal(term.value) if datatype == XSD_STRING else Literal(term.value, datatype=URIRef(datatype))
    raise TypeError(f"{term}: not a term of a triple")


def add_quads(graph: Graph, quads: Iterable[ox.Quad]) -> Graph:
    graph.addN((rdflib_term(q.subject), rdflib_term(q.predicate), rdflib_term(q.object), graph) for q in quads)
    return graph


def parse_turtle(path: Path, graph: Graph) -> Graph:
    """Adds a Turtle file's triples to the graph. Oxigraph (Rust) parses: about ten times faster than
    rdflib's parser. Raises SyntaxError with the line and column of a mistake."""
    return add_quads(graph, ox.parse(path=path, format=ox.RdfFormat.TURTLE))


def parse_files(paths: list[Path]) -> tuple[Graph, list[ParseError]]:
    """Parse every file into one graph, collecting syntax errors instead of stopping at the first."""
    graph = new_graph()
    errors: list[ParseError] = []
    for path in paths:
        try:
            parse_turtle(path, graph)
        except SyntaxError as error:
            errors.append(ParseError(path, str(error)))
    return graph, errors


@dataclass
class Sources:
    data_dir: Path
    ontology_dir: Path

    @property
    def data_files(self) -> list[Path]:
        return turtle_files(self.data_dir)

    @property
    def ontology_files(self) -> list[Path]:
        """The ontology itself: its header, classes, shared properties, vocabularies and annotations."""
        rules = self.ontology_dir / "rules"
        return [path for path in turtle_files(self.ontology_dir) if not path.is_relative_to(rules)]

    @property
    def shape_files(self) -> list[Path]:
        """SHACL shapes the graph must conform to."""
        return turtle_files(self.ontology_dir / "rules" / "validation")

    @property
    def reasoning_files(self) -> list[Path]:
        """SHACL rules that add inferred triples before validation."""
        return turtle_files(self.ontology_dir / "rules" / "reasoning")


def load_all(sources: Sources) -> tuple[Graph, Graph, Graph, list[ParseError]]:
    """Data, ontology (classes, properties, vocabularies) and shapes graphs, plus any parse errors."""
    if not sources.ontology_dir.is_dir():
        raise FileNotFoundError(
            f"Ontology not found at {sources.ontology_dir} (it is the ontology/ folder of this repo)."
        )
    data, data_errors = parse_files(sources.data_files)
    ontology, ontology_errors = parse_files(sources.ontology_files)
    shapes, shape_errors = parse_files(sources.shape_files)
    return data, ontology, shapes, data_errors + ontology_errors + shape_errors
