"""SHACL validation in Rust: Oxigraph infers, rudof checks the shapes.

1. the reasoning rules (reasoning.py) until nothing new follows;
2. the RDFS closure, so that shapes see the classes and properties the ontology implies
   (owlrl's RDFS rules, without the ones that only add triples about literals), until nothing new
   follows;
3. the shapes, checked by rudof.
"""

from dataclasses import dataclass

import pyoxigraph as ox
import pyrudof
from rdflib import Graph, URIRef
from rdflib.namespace import SH

from legalgraph.reasoning import infer_into, to_store, until_fixpoint


@dataclass(frozen=True)
class Result:
    focus: str
    path: str | None
    value: str | None
    value_is_iri: bool
    message: str | None
    severity: str  # "Violation" or "Warning"


# owlrl's RDFSClosure rules, one SPARQL update each. Literal objects cannot become subjects.
RDFS_RULES = [
    # rdf1 - every predicate is a property.
    "INSERT { ?p a rdf:Property } WHERE { ?s ?p ?o FILTER NOT EXISTS { ?p a rdf:Property } }",
    # Rule rdfs2 - domain
    "INSERT { ?s a ?c } WHERE { ?p rdfs:domain ?c . ?s ?p ?o FILTER NOT EXISTS { ?s a ?c } }",
    # Rule rdfs3 - range, for resources only
    "INSERT { ?o a ?c } WHERE { ?p rdfs:range ?c . ?s ?p ?o FILTER (!isLiteral(?o)) FILTER NOT EXISTS { ?o a ?c } }",
    # Rule rdfs4a/b - everything named is a resource
    "INSERT { ?s a rdfs:Resource } WHERE { ?s ?p ?o FILTER NOT EXISTS { ?s a rdfs:Resource } }",
    "INSERT { ?o a rdfs:Resource } WHERE { ?s ?p ?o FILTER (!isLiteral(?o)) FILTER NOT EXISTS { ?o a rdfs:Resource } }",
    # Rule rdfs5 - subPropertyOf is transitive
    "INSERT { ?a rdfs:subPropertyOf ?c } WHERE { ?a rdfs:subPropertyOf ?b . ?b rdfs:subPropertyOf ?c"
    " FILTER NOT EXISTS { ?a rdfs:subPropertyOf ?c } }",
    # Rule rdfs6 - every property is a subproperty of itself
    "INSERT { ?p rdfs:subPropertyOf ?p } WHERE { ?p a rdf:Property FILTER NOT EXISTS { ?p rdfs:subPropertyOf ?p } }",
    # Rule rdfs7 - a statement holds for the superproperty
    "INSERT { ?s ?q ?o } WHERE { ?p rdfs:subPropertyOf ?q . ?s ?p ?o FILTER (?p != ?q)"
    " FILTER NOT EXISTS { ?s ?q ?o } }",
    # Rule rdfs8 - every class is a subclass of rdfs:Resource
    "INSERT { ?c rdfs:subClassOf rdfs:Resource } WHERE { ?c a rdfs:Class"
    " FILTER NOT EXISTS { ?c rdfs:subClassOf rdfs:Resource } }",
    # Rule rdfs9 - instances of a subclass are instances of the class
    "INSERT { ?s a ?d } WHERE { ?c rdfs:subClassOf ?d . ?s a ?c FILTER (?c != ?d) FILTER NOT EXISTS { ?s a ?d } }",
    # Rule rdfs10 - every class is a subclass of itself
    "INSERT { ?c rdfs:subClassOf ?c } WHERE { ?c a rdfs:Class FILTER NOT EXISTS { ?c rdfs:subClassOf ?c } }",
    # Rule rdfs11 - subClassOf is transitive
    "INSERT { ?a rdfs:subClassOf ?c } WHERE { ?a rdfs:subClassOf ?b . ?b rdfs:subClassOf ?c"
    " FILTER NOT EXISTS { ?a rdfs:subClassOf ?c } }",
    # Rule rdfs12 - container membership properties are subproperties of rdfs:member
    "INSERT { ?p rdfs:subPropertyOf rdfs:member } WHERE { ?p a rdfs:ContainerMembershipProperty"
    " FILTER NOT EXISTS { ?p rdfs:subPropertyOf rdfs:member } }",
    # Rule rdfs13 - datatypes are subclasses of rdfs:Literal
    "INSERT { ?d rdfs:subClassOf rdfs:Literal } WHERE { ?d a rdfs:Datatype"
    " FILTER NOT EXISTS { ?d rdfs:subClassOf rdfs:Literal } }",
]


def infer(data: Graph, ontology: Graph, rules: Graph) -> ox.Store:
    store = to_store(data, ontology)
    infer_into(store, rules)
    until_fixpoint(store, RDFS_RULES)
    return store


def term(text: str | None) -> tuple[str | None, bool]:
    """rudof prints IRIs bare and literals quoted; returns the lexical value and whether it is an IRI."""
    if text is None:
        return None, False
    if text.startswith('"'):
        return text[1 : text.rindex('"')], False
    return text.strip("<>"), True


def validate(data: Graph, ontology: Graph, shapes: Graph, rules: Graph) -> list[Result]:
    store = infer(data, ontology, rules)
    rudof = pyrudof.Rudof(pyrudof.RudofConfig())
    ntriples = store.dump(format=ox.RdfFormat.N_TRIPLES, from_graph=ox.DefaultGraph()).decode()
    rudof.read_data(ntriples, pyrudof.RDFFormat.NTriples)
    rudof.read_shacl(shapes.serialize(format="turtle"))
    report = rudof.validate_shacl()
    results = []
    for entry in report.violations:
        severity = str(entry.severity).rsplit("#", 1)[-1].strip(">").removeprefix("sh:")
        if severity not in ("Violation", "Warning"):
            raise ValueError(f"{entry.source_shape}: severity {severity}; the shapes use sh:Violation and sh:Warning")
        value, is_iri = term(entry.value)
        message, _ = term(entry.message)
        # rudof does not use an sh:message stated on a node shape for that shape's own constraints
        # (sh:or, sh:class at node level). Apply it here for node-level results.
        shape, shape_is_iri = term(entry.source_shape)
        if entry.path is None and shape_is_iri and shape:
            stated = shapes.value(URIRef(shape), SH.message)
            if stated is not None:
                message = str(stated)
        results.append(
            Result(
                focus=term(entry.focus_node)[0] or "",
                path=term(entry.path)[0],
                value=value,
                value_is_iri=is_iri,
                message=message,
                severity=severity,
            )
        )
    return results
