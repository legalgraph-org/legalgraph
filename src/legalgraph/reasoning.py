"""Reasoning: the SHACL rules of ontology/rules/reasoning/ add the triples that follow from the graph.

Validation runs on the inferred graph, so shapes can rely on derived properties such as lgo:within
instead of walking lgo:memberOf and lgo:subdivisionOf themselves. Properties marked lgo:inferred are
produced only here: the data must not state them.
"""

import pyoxigraph as ox
from rdflib import RDF, Graph, Literal, URIRef
from rdflib.namespace import SH

from legalgraph import LGO
from legalgraph.load import Sources, add_quads, parse_files


def load_rules(sources: Sources) -> Graph:
    """The reasoning rules. Syntax errors surface in validation, which parses the same files."""
    rules, _ = parse_files(sources.reasoning_files)
    return rules


PREFIXES = (
    "PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>\n"
)


def to_store(*graphs: Graph) -> ox.Store:
    """The graphs in an Oxigraph store, the SPARQL engine the rules and the RDFS closure run in."""
    store = ox.Store()
    for graph in graphs:
        store.bulk_load(input=graph.serialize(format="nt", encoding="utf-8"), format=ox.RdfFormat.N_TRIPLES)
    return store


def until_fixpoint(store: ox.Store, updates: list[str]) -> None:
    """Applies the SPARQL updates in turn until a round adds nothing."""
    size = -1
    while size != len(store):
        size = len(store)
        for update in updates:
            store.update(PREFIXES + update)


def rule_updates(rules: Graph) -> list[str]:
    """Each sh:SPARQLRule as one INSERT over all focus nodes of its shape at once. The rules target
    classes (sh:targetClass), whose instances include those of their subclasses, as in SHACL."""
    updates = []
    for shape, rule in rules.subject_objects(SH.rule):
        if (rule, RDF.type, SH.SPARQLRule) not in rules:
            raise ValueError(f"{rule}: a reasoning rule is an sh:SPARQLRule")
        classes = list(rules.objects(shape, SH.targetClass))
        if not classes or set(rules.predicates(shape)) & {SH.targetNode, SH.targetSubjectsOf, SH.targetObjectsOf}:
            raise ValueError(f"{shape}: a reasoning rule's shape targets classes (sh:targetClass) only")
        construct = str(rules.value(rule, SH.construct))
        head, _, body = construct.partition("CONSTRUCT")
        template, _, where = body.partition("WHERE")
        where = where.strip()
        if not (where.startswith("{") and where.endswith("}")):
            raise ValueError(f"{rule}: CONSTRUCT … WHERE {{ … }} expected")
        targets = " UNION ".join(f"{{ ?this a/rdfs:subClassOf* <{c}> }}" for c in classes)
        updates.append(
            f"{head}INSERT {template.strip().replace('$this', '?this')}\n"
            f"WHERE {{ {targets} {where[1:-1].replace('$this', '?this')} }}"
        )
    return updates


def infer_into(store: ox.Store, rules: Graph) -> None:
    """Everything the rules infer, added to the store until nothing new follows."""
    if len(rules):
        until_fixpoint(store, rule_updates(rules))


def infer(graph: Graph, rules: Graph) -> Graph:
    """A copy of the graph with everything the rules infer, applied until nothing new follows."""
    store = to_store(graph)
    infer_into(store, rules)
    return add_quads(Graph(), store.quads_for_pattern(None, None, None, ox.DefaultGraph()))


def inferred_properties(ontology: Graph) -> set[URIRef]:
    return {p for p in ontology.subjects(LGO.inferred, Literal(True)) if isinstance(p, URIRef)}


def stated_inferences(data: Graph, ontology: Graph) -> list[str]:
    """Data that states a property only the reasoning rules may produce."""
    problems = set()
    for prop in inferred_properties(ontology):
        for subject in data.subjects(prop, None):
            problems.add(f"{data.qname(subject)} states {data.qname(prop)}, which only the reasoning rules infer")
    return sorted(problems)
