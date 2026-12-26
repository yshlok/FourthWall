var FourthWall = (function () {
    function activeComp() {
        var comp = app.project && app.project.activeItem;
        if (!(comp instanceof CompItem)) throw new Error("Open a composition in After Effects.");
        return comp;
    }

    function undo(label, action) {
        app.beginUndoGroup("FourthWall " + label);
        try {
            return action();
        } finally {
            app.endUndoGroup();
        }
    }

    function addLayer(comp, kind) {
        switch (kind) {
        case "null":
            return comp.layers.addNull();
        case "camera":
            return comp.layers.addCamera("Camera", [comp.width / 2, comp.height / 2]);
        case "text":
            return comp.layers.addText("Text");
        case "solid":
            return comp.layers.addSolid([0, 0, 0], "Solid", comp.width, comp.height, comp.pixelAspect);
        case "adjustment":
            var layer = comp.layers.addSolid([1, 1, 1], "Adjustment", comp.width, comp.height, comp.pixelAspect);
            layer.adjustmentLayer = true;
            return layer;
        default:
            throw new Error("Unknown layer type.");
        }
    }

    function createLayer(kind, parent) {
        var comp = activeComp();
        var selected = comp.selectedLayers;
        if (parent && kind === "camera") throw new Error("Camera creation requires Parent selected layers to be unchecked.");
        for (var i = 0; parent && i < selected.length; i++) {
            if (selected[i].locked) throw new Error("Unlock selected layers before parenting.");
        }
        return undo("Create Layer", function () {
            for (var index = selected.length - 1; index >= 0; index--) {
                var target = selected[index];
                var layer = addLayer(comp, kind);
                layer.inPoint = target.inPoint;
                layer.outPoint = target.outPoint;
                layer.moveBefore(target);
                if (parent) target.parent = layer;
            }
            if (!selected.length) addLayer(comp, kind);
            return "Created " + (selected.length || 1) + (selected.length > 1 ? " layers." : " layer.");
        });
    }

    function isVisualLayer(layer) {
        return layer.matchName === "ADBE Text Layer" || layer.matchName === "ADBE Vector Layer" ||
            (layer instanceof AVLayer && (layer.hasVideo || layer.nullLayer));
    }

    function measure(probe, body, time) {
        probe.expression = "var result=(function(){" + body + "})();[result[0],result[1],result.length>2?result[2]:0];";
        var result = probe.valueAtTime(time, false);
        if (probe.expressionError || !isFinite(result[0]) || !isFinite(result[1]) || !isFinite(result[2])) {
            throw new Error("After Effects could not measure the selection. " + (probe.expressionError || ""));
        }
        return result;
    }

    function selectedMasks(layer) {
        var selected = layer.selectedProperties;
        var masks = {};
        var result = [];
        for (var i = 0; selected && i < selected.length; i++) {
            var prop = selected[i];
            for (var n = prop.propertyDepth; prop && n > 0; n--) {
                if (prop.matchName === "ADBE Mask Atom") {
                    var index = prop.propertyIndex;
                    if (!masks[index]) {
                        masks[index] = true;
                        var shape = prop.property("ADBE Mask Shape");
                        if (shape) result.push({ layer: layer, mask: index, shape: shape });
                    }
                    break;
                }
                prop = prop.parentProperty;
            }
        }
        return result;
    }

    function isProjected(layer) {
        for (var current = layer; current; current = current.parent) if (current.threeDLayer) return true;
        return false;
    }

    function alignmentBounds(probe, entry, time, axis) {
        var layer = entry.layer;
        var expression = "var L=thisComp.layer(" + layer.index + "),axis=" + axis + ";";
        if (entry.mask) {
            expression += "var path=L.mask(" + entry.mask + ").maskPath, p=path.points(time), ins=path.inTangents(time), outs=path.outTangents(time);" +
                "var lo=Infinity,hi=-Infinity;" +
                "function coord(point){return L.toComp(point,time)[axis];}" +
                "function add(v){lo=Math.min(lo,v);hi=Math.max(hi,v);}" +
                "function lerp(a,b,t){return a+(b-a)*t;}" +
                "function bez(a,b,c,d,t){return lerp(lerp(lerp(a,b,t),lerp(b,c,t),t),lerp(lerp(b,c,t),lerp(c,d,t),t),t);}" +
                "for(var i=0;i<p.length;i++) add(coord(p[i]));" +
                "var count=path.isClosed()?p.length:p.length-1;" +
                "for(var i=0;i<count;i++){var j=(i+1)%p.length;" +
                "var a=p[i],b=[a[0]+outs[i][0],a[1]+outs[i][1]],d=p[j],c=[d[0]+ins[j][0],d[1]+ins[j][1]];" +
                (entry.projected
                    ? "for(var k=1;k<16;k++){var t=k/16;add(coord([bez(a[0],b[0],c[0],d[0],t),bez(a[1],b[1],c[1],d[1],t)]));}"
                    : "var A=coord(a),B=coord(b),C=coord(c),D=coord(d);" +
                      "var q=-A+3*B-3*C+D,r=2*(A-2*B+C),s=B-A,roots=[];" +
                      "if(Math.abs(q)<1e-8){if(Math.abs(r)>1e-8)roots=[-s/r];}" +
                      "else{var disc=r*r-4*q*s;if(disc>=0){var root=Math.sqrt(disc);roots=[(-r-root)/(2*q),(-r+root)/(2*q)];}}" +
                      "for(var k=0;k<roots.length;k++){var t=roots[k];if(t>0&&t<1)add(bez(A,B,C,D,t));}") +
                "}return [lo,hi];";
        } else if (layer.nullLayer) {
            expression += "var point=L.toComp(L.anchorPoint,time)[axis];return [point,point];";
        } else {
            expression += "var r=L.sourceRectAtTime(L.sourceTime(time)," + (layer.matchName === "ADBE Vector Layer") + ");" +
                "var x=r.left,y=r.top,X=x+r.width,Y=y+r.height;" +
                "var a=L.toComp([x,y],time)[axis],b=L.toComp([X,y],time)[axis]," +
                "c=L.toComp([x,Y],time)[axis],d=L.toComp([X,Y],time)[axis];" +
                "return [Math.min(a,b,c,d),Math.max(a,b,c,d)];";
        }
        return measure(probe, expression, time);
    }

    function alignmentDelta(probe, entry, time, dx, dy) {
        var layer = entry.layer;
        var shift = "[" + dx + "," + dy + "]";
        if (entry.projected) {
            var point = entry.mask ? "L.mask(" + entry.mask + ").maskPath.points(time)[0]" : "L.anchorPoint";
            var vector = entry.mask ? "return [b[0]-a[0],b[1]-a[1]];" :
                "var v=L.toWorldVec([b[0]-a[0],b[1]-a[1],0],time);return L.hasParent?L.parent.fromWorldVec(v,time):v;";
            return measure(probe, "var L=thisComp.layer(" + layer.index + ");var p=L.toComp(" + point + ",time);" +
                "var a=L.fromCompToSurface([p[0],p[1]],time),b=L.fromCompToSurface([p[0]+" + dx + ",p[1]+" + dy + "],time);" + vector, time);
        }
        var basis = entry.mask ? layer : layer.parent;
        return basis ? measure(probe, "return thisComp.layer(" + basis.index + ").fromCompVec(" + shift + ",time);", time) : [dx, dy, 0];
    }

    function moveMask(path, delta, time) {
        var value = path.valueAtTime(time, false);
        var vertices = value.vertices;
        for (var i = 0; i < vertices.length; i++) vertices[i] = [vertices[i][0] + delta[0], vertices[i][1] + delta[1]];
        value.vertices = vertices;
        if (path.numKeys) path.setValueAtTime(time, value);
        else path.setValue(value);
    }

    function moveLayerPosition(prop, delta, time, threeD) {
        var count = threeD ? 3 : 2;
        if (prop.dimensionsSeparated) {
            for (var i = 0; i < count; i++) {
                if (Math.abs(delta[i]) < 0.00001) continue;
                var part = prop.getSeparationFollower(i);
                var value = part.valueAtTime(time, false) + delta[i];
                if (part.numKeys) part.setValueAtTime(time, value);
                else part.setValue(value);
            }
            return;
        }
        var next = prop.valueAtTime(time, false);
        var values = [];
        for (var j = 0; j < next.length; j++) values.push(next[j] + delta[j]);
        if (prop.numKeys) prop.setValueAtTime(time, values);
        else prop.setValue(values);
    }

    function simpleLayerBounds(entry, time, axis) {
        var layer = entry.layer;
        var transform = layer.property("ADBE Transform Group");
        var position = entry.position;
        var at = position.dimensionsSeparated ? position.getSeparationFollower(axis).valueAtTime(time, false)
            : position.valueAtTime(time, false)[axis];
        if (layer.nullLayer) return [at, at];
        var anchor = transform.property("ADBE Anchor Point").valueAtTime(time, false);
        var scale = transform.property("ADBE Scale").valueAtTime(time, false);
        var angle = transform.property("ADBE Rotate Z").valueAtTime(time, false) * Math.PI / 180;
        var localTime = (time - layer.startTime) * 100 / layer.stretch;
        var rect = layer.sourceRectAtTime(localTime, layer.matchName === "ADBE Vector Layer");
        var x = (rect.left - anchor[0]) * scale[0] / 100;
        var y = (rect.top - anchor[1]) * scale[1] / 100;
        var width = rect.width * scale[0] / 100;
        var height = rect.height * scale[1] / 100;
        var dx = axis === 0 ? Math.cos(angle) : Math.sin(angle);
        var dy = axis === 0 ? -Math.sin(angle) : Math.cos(angle);
        var edge = at + dx * x + dy * y;
        return [edge + Math.min(0, dx * width) + Math.min(0, dy * height),
            edge + Math.max(0, dx * width) + Math.max(0, dy * height)];
    }

    function entryBounds(probe, entry, time, axis) {
        var bounds = entry.simple ? simpleLayerBounds(entry, time, axis) : alignmentBounds(probe, entry, time, axis);
        if (!bounds || !isFinite(bounds[0]) || !isFinite(bounds[1])) throw new Error("Could not measure the bounds of " + entry.layer.name + ".");
        return bounds;
    }

    function alignmentEdge(bounds, fraction) {
        if (fraction === 0) return bounds[0];
        if (fraction === 1) return bounds[1];
        return (bounds[0] + bounds[1]) / 2;
    }

    function align(direction, target) {
        var directions = { left: [0, 0], center: [0, 0.5], right: [0, 1], top: [1, 0], middle: [1, 0.5], bottom: [1, 1] };
        var directionSpec = directions[direction];
        if (!directionSpec) throw new Error("Choose an alignment direction.");
        var axis = directionSpec[0], fraction = directionSpec[1];
        var comp = activeComp();
        var selected = comp.selectedLayers;
        var entries = [];
        var masks = [];
        for (var i = 0; i < selected.length; i++) {
            var layer = selected[i];
            if (!isVisualLayer(layer)) continue;
            var depth = 0;
            for (var parent = layer.parent; parent; parent = parent.parent) depth++;
            entries.push({ layer: layer, depth: depth, position: layer.property("ADBE Transform Group").property("ADBE Position") });
            masks = masks.concat(selectedMasks(layer));
        }
        if (masks.length) entries = masks;
        if (!entries.length) throw new Error("Select a visual layer or a mask path.");
        var toComp = target === "composition" || entries.length === 1;
        var unlocked = 0;
        var needsProbe = false;
        for (var j = 0; j < entries.length; j++) {
            var item = entries[j];
            item.projected = isProjected(item.layer);
            var source = item.layer.source;
            item.simple = !item.mask && !item.projected && !item.layer.parent &&
                (!source || Math.abs(source.pixelAspect - comp.pixelAspect) < 0.0001);
            if (!item.simple) needsProbe = true;
            if (item.layer.locked) continue;
            unlocked++;
            var prop = item.shape || item.position;
            var axes = prop.dimensionsSeparated ? (item.layer.threeDLayer ? 3 : 2) : 0;
            if (prop.expressionEnabled) throw new Error("Disable the expression on the selected path or Position before aligning.");
            for (var n = 0; n < axes; n++) {
                if (prop.getSeparationFollower(n).expressionEnabled) throw new Error("Disable Position expressions before alignment.");
            }
        }
        if (!unlocked) throw new Error("Unlock a selected layer to align it.");
        return undo("Align", function () {
            var helper = null, probe = null, remaining = 0;
            try {
                if (needsProbe) {
                    helper = comp.layers.addShape();
                    helper.moveToEnd();
                    helper.enabled = false;
                    helper.threeDLayer = true;
                    probe = helper.property("ADBE Transform Group").property("ADBE Position");
                }
                var min = 0, max = axis === 0 ? comp.width : comp.height;
                if (!toComp) { min = Infinity; max = -Infinity; }
                for (var a = 0; a < entries.length; a++) {
                    var entry = entries[a];
                    var bounds = entryBounds(probe, entry, comp.time, axis);
                    if (!toComp) { min = Math.min(min, bounds[0]); max = Math.max(max, bounds[1]); }
                    if (!entry.layer.locked) alignmentDelta(probe, entry, comp.time, axis === 0 ? 1 : 0, axis === 1 ? 1 : 0);
                }
                var destination = alignmentEdge([min, max], fraction);
                if (!masks.length) entries.sort(function (a, b) { return a.depth - b.depth; });
                for (var k = 0; k < entries.length; k++) {
                    var part = entries[k];
                    if (part.layer.locked) continue;
                    var attempts = part.projected ? 5 : 2;
                    for (var step = 0; step < attempts; step++) {
                        var offset = destination - alignmentEdge(entryBounds(probe, part, comp.time, axis), fraction);
                        if (Math.abs(offset) < 0.04) break;
                        var delta = alignmentDelta(probe, part, comp.time, axis === 0 ? offset : 0, axis === 1 ? offset : 0);
                        if (part.mask) moveMask(part.shape, delta, comp.time);
                        else moveLayerPosition(part.position, delta, comp.time, part.layer.threeDLayer);
                    }
                    var finalEdge = alignmentEdge(entryBounds(probe, part, comp.time, axis), fraction);
                    remaining = Math.max(remaining, Math.abs(finalEdge - destination));
                }
            } finally {
                if (helper) {
                    helper.remove();
                    for (var s = 0; s < selected.length; s++) selected[s].selected = true;
                }
            }
            if (remaining > 0.25) throw new Error("The " + direction + " edge is still " + remaining.toFixed(1) + " px from the target.");
            return "Aligned " + direction + " at " + (axis === 0 ? "X " : "Y ") + Number(destination.toFixed(2)) + " px.";
        });
    }

    function pickPresets() {
        var files = File.openDialog("Add After Effects animation presets", "Animation presets:*.ffx", true);
        var paths = [];
        for (var i = 0; files && i < files.length; i++) {
            if (/\.ffx$/i.test(files[i].name)) paths.push(encodeURIComponent(files[i].fsName));
        }
        return paths.join("|");
    }

    function applyPreset(path, replaceEffects) {
        var comp = activeComp();
        var layers = comp.selectedLayers;
        if (!layers.length) throw new Error("Select the layers that should receive this preset.");
        var file = new File(path);
        if (!/\.ffx$/i.test(file.name) || !file.exists) {
            throw new Error("Preset file is missing. Remove the shortcut and add the file again.");
        }
        for (var i = 0; i < layers.length; i++) {
            if (layers[i].locked) throw new Error("Unlock selected layers before applying a preset.");
            if (typeof layers[i].applyPreset !== "function") {
                throw new Error("Selected layer does not support animation presets.");
            }
        }
        return undo("Apply Preset", function () {
            if (replaceEffects) {
                for (var index = 0; index < layers.length; index++) {
                    var effects = layers[index].property("ADBE Effect Parade");
                    if (effects) removeGroupContents(effects);
                    var text = layers[index].property("ADBE Text Properties");
                    if (text) removeGroupContents(text.property("ADBE Text Animators"));
                }
            }
            // After Effects applies the preset to the entire current layer selection.
            layers[0].applyPreset(file);
            return "Applied " + decodeURI(file.name).replace(/\.ffx$/i, "") + " at the playhead.";
        });
    }

    function removeGroupContents(group) {
        for (var i = group ? group.numProperties : 0; i >= 1; i--) group.property(i).remove();
    }

    function spatialDistance(prop, from, to, first, last) {
        var outgoing = prop.keyOutSpatialTangent(first), incoming = prop.keyInSpatialTangent(last);
        var previous = from.slice();
        var distance = 0;
        for (var step = 1; step <= 32; step++) {
            var t = step / 32, u = 1 - t;
            var squared = 0;
            for (var axis = 0; axis < from.length; axis++) {
                var coordinate = u * u * u * from[axis] + 3 * u * u * t * (from[axis] + outgoing[axis]) +
                    3 * u * t * t * (to[axis] + incoming[axis]) + t * t * t * to[axis];
                var delta = coordinate - previous[axis];
                squared += delta * delta;
                previous[axis] = coordinate;
            }
            distance += Math.sqrt(squared);
        }
        return distance;
    }

    function segmentRates(prop, first, last, dimensions) {
        var from = prop.keyValue(first), to = prop.keyValue(last);
        var seconds = prop.keyTime(last) - prop.keyTime(first);
        if (prop.isSpatial) return [spatialDistance(prop, from, to, first, last) / seconds];
        if (typeof from === "number") return [(to - from) / seconds];
        var rates = [];
        for (var i = 0; i < dimensions; i++) rates.push((to[i] - from[i]) / seconds);
        return rates;
    }

    function easeArray(rates, speedFactor, influence) {
        var result = [];
        for (var i = 0; i < rates.length; i++) {
            result.push(new KeyframeEase(rates[i] * speedFactor, influence));
        }
        return result;
    }

    function numericCurveProperty(prop) {
        if (!(prop instanceof Property) || !prop.numKeys) return false;
        var type = prop.propertyValueType;
        return type === PropertyValueType.OneD || type === PropertyValueType.TwoD ||
            type === PropertyValueType.ThreeD || type === PropertyValueType.TwoD_SPATIAL ||
            type === PropertyValueType.ThreeD_SPATIAL;
    }

    function readCurve() {
        var properties = activeComp().selectedProperties;
        var prop = null;
        var first, last;
        for (var i = 0; i < properties.length; i++) {
            var current = properties[i];
            if (!(current instanceof Property) || !current.numKeys) continue;
            var keys = current.selectedKeys;
            if (!keys.length) continue;
            if (prop || keys.length !== 2 || Math.abs(keys[0] - keys[1]) !== 1 || !numericCurveProperty(current)) {
                throw new Error("Select two adjacent keyframes on one numeric property.");
            }
            prop = current;
            first = Math.min(keys[0], keys[1]);
            last = first + 1;
        }
        if (!prop) throw new Error("Select two adjacent keyframes on one numeric property.");
        var outType = prop.keyOutInterpolationType(first);
        var inType = prop.keyInInterpolationType(last);
        var types = KeyframeInterpolationType;
        if (outType === types.HOLD || inType === types.HOLD || (prop.isSpatial && (prop.keyRoving(first) || prop.keyRoving(last)))) {
            throw new Error("Choose a segment without Hold or roving keys.");
        }
        var outgoing = prop.keyOutTemporalEase(first), incoming = prop.keyInTemporalEase(last);
        var rates = segmentRates(prop, first, last, outgoing.length);
        var curve = null;
        for (var j = 0; j < rates.length; j++) {
            if (rates[j] === 0) {
                if ((outType !== types.LINEAR && outgoing[j].speed !== 0) || (inType !== types.LINEAR && incoming[j].speed !== 0)) {
                    throw new Error("This segment returns to its starting value and cannot be normalized.");
                }
                continue;
            }
            var x1 = outType === types.LINEAR ? 0.33 : outgoing[j].influence / 100;
            var x2 = inType === types.LINEAR ? 0.67 : 1 - incoming[j].influence / 100;
            var values = [x1, outType === types.LINEAR ? x1 : x1 * outgoing[j].speed / rates[j],
                x2, inType === types.LINEAR ? x2 : 1 - (1 - x2) * incoming[j].speed / rates[j]];
            if (curve) {
                for (var k = 0; k < values.length; k++) {
                    if (Math.abs(curve[k] - values[k]) > 0.000001) throw new Error("This property has different curves per dimension. Select one separated dimension.");
                }
            } else curve = values;
        }
        if (!curve) throw new Error("Choose a segment where the property changes value.");
        return curve.join("|");
    }

    function applyCurve(x1, y1, x2, y2, mode) {
        var comp = activeComp();
        var properties = comp.selectedProperties;
        var bezier = KeyframeInterpolationType.BEZIER;
        var hold = KeyframeInterpolationType.HOLD;
        var outInfluence = Math.max(0.1, 100 * x1);
        var inInfluence = Math.max(0.1, 100 * (1 - x2));
        var outSlope = 100 * y1 / outInfluence;
        var inSlope = 100 * (1 - y2) / inInfluence;
        var edits = [];
        var intervals = 0;
        for (var i = 0; i < properties.length; i++) {
            var prop = properties[i];
            if (!numericCurveProperty(prop) || prop.propertyGroup(prop.propertyDepth).locked ||
                prop.expressionEnabled ||
                !prop.isInterpolationTypeValid(bezier)) continue;
            var keys = prop.selectedKeys;
            var selected = {};
            var byKey = {};
            for (var k = 0; k < keys.length; k++) selected[keys[k]] = true;
            for (var m = 0; m < keys.length; m++) {
                var a = keys[m] - (mode === "in" ? 1 : 0);
                var b = a + 1;
                if (a < 1 || b > prop.numKeys ||
                    (mode !== "in" && mode !== "out" && !selected[b]) ||
                    prop.keyOutInterpolationType(a) === hold || prop.keyInInterpolationType(b) === hold ||
                    (prop.isSpatial && (prop.keyRoving(a) || prop.keyRoving(b)))) continue;
                var rates = segmentRates(prop, a, b, prop.keyOutTemporalEase(a).length);
                if (mode !== "in") {
                    var start = byKey[a];
                    if (!start) { start = byKey[a] = captureEase(prop, a); edits.push(start); }
                    start.outType = bezier;
                    start.outgoing = easeArray(rates, outSlope, outInfluence);
                }
                if (mode !== "out") {
                    var end = byKey[b];
                    if (!end) { end = byKey[b] = captureEase(prop, b); edits.push(end); }
                    end.inType = bezier;
                    end.incoming = easeArray(rates, inSlope, inInfluence);
                }
                intervals++;
            }
        }
        if (!edits.length) throw new Error("Select numeric keyframes with an adjacent editable, non-Hold interval.");
        return undo("Apply Curve", function () {
            for (var j = 0; j < edits.length; j++) {
                var edit = edits[j];
                var property = edit.property;
                property.setInterpolationTypeAtKey(edit.key, edit.inType, edit.outType);
                if (edit.inType === bezier && edit.outType === bezier) {
                    property.setTemporalAutoBezierAtKey(edit.key, false);
                    property.setTemporalContinuousAtKey(edit.key, false);
                }
                property.setTemporalEaseAtKey(edit.key, edit.incoming, edit.outgoing);
            }
            return "Applied curve to " + intervals + (intervals === 1 ? " interval." : " intervals.");
        });
    }

    function captureEase(property, key) {
        return {
            property: property,
            key: key,
            inType: property.keyInInterpolationType(key),
            outType: property.keyOutInterpolationType(key),
            incoming: property.keyInTemporalEase(key),
            outgoing: property.keyOutTemporalEase(key)
        };
    }

    function describeClip(comp, layer) {
        if (!(layer instanceof AVLayer) || !layer.hasVideo) throw new Error("Select one local video layer.");
        var source = layer.source;
        if (!(source instanceof FootageItem) || !source.file || !source.file.exists ||
            source.mainSource.isStill ||
            !/\.(mov|mp4|m4v|mxf|avi|mkv|webm|mpg|mpeg|mts|m2ts|wmv)$/i.test(source.file.name)) {
            throw new Error("Select one local video layer for this action.");
        }
        if (source.mainSource.loop !== 1 ||
            Math.abs(source.mainSource.nativeFrameRate - source.frameRate) > 0.001) {
            throw new Error("Use footage at its original frame rate without looping.");
        }
        if (layer.timeRemapEnabled) {
            throw new Error("Detect needs a layer without Time Remap. Undo the previous Detect to run it again.");
        }
        if (Math.abs(layer.stretch - 100) > 0.0001 || source.useProxy) {
            throw new Error("Use a layer at its original speed with proxies disabled.");
        }
        var fps = source.frameRate;
        var start = Math.max(0, layer.inPoint, layer.startTime);
        var end = Math.min(comp.duration, layer.outPoint, layer.startTime + source.duration);
        var sourceStart = (start - layer.startTime) * fps;
        var first = Math.floor(sourceStart + 0.00001);
        var count = Math.ceil((end - layer.startTime) * fps - 0.00001) - first;
        if (count < 1 || !(fps >= 1 && fps <= 999)) throw new Error("The clip needs a visible frame and a source rate of 1–999 fps.");
        return {
            first: first,
            count: count,
            fps: fps,
            start: start,
            end: end,
            token: [
                encodeURIComponent(source.file.fsName), comp.id, layer.id, first, count, fps,
                start, end, layer.startTime, source.id, comp.frameDuration, source.frameRate,
                source.width, source.height
            ].join("|")
        };
    }

    function selectedClip() {
        var comp = activeComp();
        if (comp.selectedLayers.length !== 1) throw new Error("Select one local video layer.");
        return describeClip(comp, comp.selectedLayers[0]).token;
    }

    function checkedClip(token) {
        var fields = token.split("|");
        var comp = app.project.itemByID(Number(fields[1]));
        var layer = app.project.layerByID(Number(fields[2]));
        if (!(comp instanceof CompItem) || !layer || layer.containingComp.id !== comp.id) {
            throw new Error("The original clip is no longer available.");
        }
        var clip = describeClip(comp, layer);
        if (clip.token !== token) throw new Error("The clip changed during processing. Select it and run the operation again.");
        clip.comp = comp;
        clip.layer = layer;
        return clip;
    }

    function writeFrameKeys(remap, times, values) {
        remap.setValuesAtTimes(times, values);
        var keep = times.length - 1;
        for (var index = remap.numKeys; index >= 1; index--) {
            if (keep >= 0 && Math.abs(remap.keyTime(index) - times[keep]) < 0.000001) {
                remap.setInterpolationTypeAtKey(index, KeyframeInterpolationType.LINEAR, KeyframeInterpolationType.LINEAR);
                keep--;
            } else {
                remap.removeKey(index);
            }
        }
    }

    function markDetectedFrames(token, kept) {
        var clip = checkedClip(token);
        if (!kept.length || kept.length > 12000 || kept[0] !== 0) throw new Error("Invalid source-frame scan.");
        var layer = clip.layer;
        if (layer.locked || !layer.canSetTimeRemapEnabled) throw new Error("Select an unlocked video layer.");
        var times = [];
        var values = [];
        var previous = -1;
        for (var i = 0; i < kept.length; i++) {
            var frame = kept[i];
            if (frame <= previous || frame >= clip.count || frame !== Math.floor(frame)) {
                throw new Error("The detection result is invalid.");
            }
            previous = frame;
        }
        var step = clip.comp.frameDuration;
        var firstTick = Math.ceil(clip.start / step - 0.00001);
        var lastTick = Math.ceil(clip.end / step - 0.00001);
        if (lastTick <= firstTick) throw new Error("The trim contains no composition frames.");
        if (lastTick - firstTick > 12000) throw new Error("Trim the layer to 12,000 composition frames or fewer.");
        var runIndex = 0;
        var lastRun = -1;
        for (var tick = firstTick; tick < lastTick; tick++) {
            var time = tick * step;
            var local = Math.floor((time - layer.startTime) * clip.fps + 0.00001) - clip.first;
            local = Math.max(0, Math.min(clip.count - 1, local));
            while (runIndex + 1 < kept.length && kept[runIndex + 1] <= local) runIndex++;
            if (runIndex === lastRun) continue;
            times.push(time);
            values.push((clip.first + local) / clip.fps);
            lastRun = runIndex;
        }
        var duplicates = lastTick - firstTick - times.length;
        return undo("Detect Dead Frames", function () {
            layer.timeRemapEnabled = true;
            try {
                var remap = layer.property("ADBE Time Remapping");
                writeFrameKeys(remap, times, values);
                try { remap.selected = true; } catch (_) {}
                if (!duplicates) return "Marked " + times.length + " frames. No dead frames found.";
                return "Marked " + times.length + " retained frames. Found " + duplicates + " dead frames.";
            } catch (error) {
                layer.timeRemapEnabled = false;
                throw error;
            }
        });
    }

    function regroupFrames() {
        var comp = activeComp();
        var layer = comp.selectedLayers[0];
        if (comp.selectedLayers.length !== 1 || !(layer instanceof AVLayer) ||
            layer.locked || !layer.timeRemapEnabled) {
            throw new Error("Run Detect, then select the clip's Time Remap keys.");
        }
        var remap = layer.property("ADBE Time Remapping");
        var keys = remap.selectedKeys;
        if (!keys.length && remap.numKeys >= 2 && !remap.expressionEnabled) {
            keys = [];
            for (var k = 1; k <= remap.numKeys; k++) keys.push(k);
        }
        if (!keys.length || keys.length !== remap.numKeys || remap.expressionEnabled) {
            throw new Error("Select all Time Remap keys on the detected clip.");
        }
        var start = Math.ceil(Math.max(0, layer.inPoint, remap.keyTime(keys[0])) / comp.frameDuration - 0.00001) * comp.frameDuration;
        var end = start + Math.max(1, keys.length - 1) * comp.frameDuration;
        if (end > comp.duration + 0.00001) throw new Error("Extend the composition to fit the regrouped layer.");
        var times = [];
        var values = [];
        for (var i = 0; i < keys.length; i++) {
            times.push(start + i * comp.frameDuration);
            values.push(remap.keyValue(keys[i]));
        }
        return undo("Regroup Frames", function () {
            writeFrameKeys(remap, times, values);
            layer.inPoint = start;
            layer.outPoint = Math.min(end, comp.duration);
            if (layer.hasAudio) layer.audioEnabled = false;
            return "Regrouped " + keys.length + " frames.";
        });
    }

    function clearDiskCache() {
        var command = app.findMenuCommandId("All Disk Cache...") ||
            app.findMenuCommandId("All Disk Cache\u2026") || app.findMenuCommandId("All Disk Cache");
        if (!command) throw new Error("After Effects could not locate its All Disk Cache menu command.");
        app.executeCommand(command);
        return "Opened After Effects' Clear Disk Cache command.";
    }

    var EXPORT_FORMATS = {
        avi: {
            label: "AVI (Lossless)",
            ext: ".avi",
            sequence: false,
            templates: ["Lossless", "AVI"],
            formats: ["AVI", "Video for Windows"],
            formatPattern: /^(?:AVI|Video for Windows)$/i
        },
        h264: {
            label: "H.264",
            ext: ".mp4",
            sequence: false,
            templates: [
                "H.264 - Match Render Settings - 15 Mbps",
                "H.264 - Match Render Settings - 40 Mbps",
                "H.264 - Match Render Settings - 5 Mbps",
                "H.264"
            ],
            templatePattern: /^H\.264/i,
            formats: ["H.264"],
            formatPattern: /^H\.264$/i
        },
        jpeg: {
            label: "JPEG Sequence",
            ext: ".jpg",
            sequence: true,
            templates: ["JPEG Sequence", "JPEG"],
            templatePattern: /^JPEG(?:\s+Sequence)?$/i,
            formats: ["JPEG Sequence", "JPEG"],
            formatPattern: /^JPEG(?:\s+Sequence)?$/i
        },
        png: {
            label: "PNG Sequence",
            ext: ".png",
            sequence: true,
            templates: ["PNG Sequence", "FourthWall PNG", "PNG"],
            templatePattern: /^PNG(?:\s+Sequence)?$/i,
            formats: ["PNG Sequence", "PNG"],
            formatPattern: /^PNG(?:\s+Sequence)?$/i
        },
        quicktime: {
            label: "QuickTime",
            ext: ".mov",
            sequence: false,
            templates: ["High Quality", "QuickTime", "Apple ProRes 422"],
            templatePattern: /^QuickTime/i,
            formats: ["QuickTime"],
            formatPattern: /^QuickTime$/i
        },
        mp3: {
            label: "MP3",
            ext: ".mp3",
            sequence: false,
            templates: ["MP3"],
            templatePattern: /^MP3/i,
            formats: ["MP3", "MP3 Audio"],
            formatPattern: /^MP3(?:\s+Audio)?$/i
        },
        wav: {
            label: "WAV",
            ext: ".wav",
            sequence: false,
            templates: ["WAV", "Wave", "Waveform Audio"],
            templatePattern: /^(?:WAV|Wave|Waveform)/i,
            formats: ["WAV", "Wave", "Waveform Audio"],
            formatPattern: /^(?:WAV|Wave|Waveform(?:\s+Audio)?)$/i
        }
    };

    function readOutputFormat(output) {
        try { return String(output.getSettings(GetSettingsFormat.STRING).Format || ""); }
        catch (_) { return ""; }
    }

    function applyOutputModuleFormat(output, spec) {
        if (!output) throw new Error("Render Queue item has no output module.");
        var templates = output.templates || [];
        for (var c = 0; c < spec.templates.length; c++) {
            for (var t = 0; t < templates.length; t++) {
                if (templates[t] !== spec.templates[c]) continue;
                try {
                    output.applyTemplate(spec.templates[c]);
                    if (spec.formatPattern.test(readOutputFormat(output))) return;
                } catch (_) {}
            }
        }
        if (spec.templatePattern) {
            for (var i = 0; i < templates.length; i++) {
                if (!spec.templatePattern.test(templates[i])) continue;
                try {
                    output.applyTemplate(templates[i]);
                    if (spec.formatPattern.test(readOutputFormat(output))) return;
                } catch (_) {}
            }
        }
        for (var f = 0; f < spec.formats.length; f++) {
            try {
                output.setSettings({ "Format": spec.formats[f] });
                if (spec.formatPattern.test(readOutputFormat(output))) return;
            } catch (_) {}
        }
        throw new Error("After Effects could not apply output format '" + spec.label + "'.");
    }

    function safeExportName(raw, fallback) {
        var cleaned = String(raw || "")
            .replace(new RegExp('[<>:"/\\\\|?*\\x00-\\x1f]', "g"), "_")
            .replace(/\s+/g, " ")
            .replace(/^\s+|\s+$/g, "")
            .replace(/[. ]+$/, "");
        return cleaned || fallback;
    }

    function resolveOutputFile(folder, baseName, spec, usedNames) {
        if (!spec.sequence) {
            var candidate = new File(folder + "/" + baseName + spec.ext);
            var suffix = 2;
            while (usedNames[candidate.fsName.toLowerCase()] || candidate.exists) {
                candidate = new File(folder + "/" + baseName + " (" + suffix + ")" + spec.ext);
                suffix++;
            }
            usedNames[candidate.fsName.toLowerCase()] = true;
            return candidate;
        }
        var seqDir = new Folder(folder + "/" + baseName);
        var dirSuffix = 2;
        while (usedNames[seqDir.fsName.toLowerCase()] || (seqDir.exists && seqDir.getFiles().length > 0)) {
            seqDir = new Folder(folder + "/" + baseName + " (" + dirSuffix + ")");
            dirSuffix++;
        }
        usedNames[seqDir.fsName.toLowerCase()] = true;
        if (!seqDir.exists) seqDir.create();
        return new File(seqDir.fsName + "/" + seqDir.name + "_[#####]" + spec.ext);
    }

    function exportRenderQueue(formatKey, encodedFolder, renderNow) {
        var spec = EXPORT_FORMATS[formatKey || "avi"];
        if (!spec) throw new Error("Choose a valid Output Module format.");
        var customFolder = encodedFolder ? decodeURIComponent(encodedFolder) : "";
        if (customFolder) {
            var chosenDir = new Folder(customFolder);
            if (!chosenDir.exists) throw new Error("The selected Output To folder does not exist.");
            customFolder = chosenDir.fsName;
        }
        var queue = app.project.renderQueue;
        if (queue.rendering) throw new Error("Wait for the current Render Queue render to finish before queuing clips.");

        var jobs = [];
        var skipped = 0;
        var active = app.project && app.project.activeItem;
        if (active instanceof CompItem) {
            var selected = active.selectedLayers;
            if (!selected.length) {
                jobs.push({ comp: active, name: active.name, workArea: true });
            } else {
                var step = active.frameDuration;
                var totalTicks = Math.max(1, Math.round(active.duration / step));
                var layerJobs = [];
                for (var i = 0; i < selected.length; i++) {
                    var layer = selected[i];
                    var rawStart = Math.max(0, Math.min(layer.inPoint, layer.outPoint));
                    var rawEnd = Math.min(active.duration, Math.max(layer.inPoint, layer.outPoint));
                    var firstTick = Math.ceil(rawStart / step - 0.001);
                    var lastTick = Math.ceil(rawEnd / step - 0.001);
                    if (lastTick > totalTicks) lastTick = totalTicks;
                    if (lastTick <= firstTick) {
                        skipped++;
                        continue;
                    }
                    layerJobs.push({
                        comp: active,
                        layer: layer,
                        name: layer.name,
                        workArea: false,
                        start: firstTick * step,
                        duration: (lastTick - firstTick) * step
                    });
                }
                if (!layerJobs.length) throw new Error("Selected layers have no visible range inside the composition.");
                layerJobs.sort(function (a, b) {
                    return Math.abs(a.start - b.start) > 0.00001 ? a.start - b.start : a.layer.index - b.layer.index;
                });
                jobs = layerJobs;
            }
        } else {
            var projSel = app.project ? app.project.selection : [];
            for (var s = 0; s < projSel.length; s++) {
                if (projSel[s] instanceof CompItem) {
                    jobs.push({ comp: projSel[s], name: projSel[s].name, workArea: true });
                }
            }
            if (!jobs.length) throw new Error("Open a composition or select comps in the Project panel to export.");
        }

        var usedNames = {};
        var created = [];
        var missingDest = false;
        try {
            for (var j = 0; j < jobs.length; j++) {
                var job = jobs[j];
                var item = queue.items.add(job.comp);
                created.push(item);
                try { item.applyTemplate("Best Settings"); } catch (_) {}
                if (!job.workArea) {
                    // Shrink duration at t=0 before shifting start so AE never clamps against prior Work Area duration.
                    item.timeSpanStart = 0;
                    item.timeSpanDuration = job.duration;
                    item.timeSpanStart = job.start;
                    item.timeSpanDuration = job.duration;
                }
                var output = item.outputModule(1);
                applyOutputModuleFormat(output, spec);
                var defaultParent = (output.file && output.file.parent) ? output.file.parent.fsName : "";
                var projectFolder = (app.project.file && app.project.file.parent) ? app.project.file.parent.fsName : "";
                var folder = customFolder || projectFolder || defaultParent;
                if (folder) {
                    var safeName = safeExportName(job.name, "Clip_" + (j + 1));
                    output.file = resolveOutputFile(folder, safeName, spec, usedNames);
                } else {
                    missingDest = true;
                }
            }
        } catch (error) {
            for (var r = created.length - 1; r >= 0; r--) {
                try { created[r].remove(); } catch (_) {}
            }
            throw error;
        }
        try { if (typeof queue.showWindow === "function") queue.showWindow(true); } catch (_) {}
        if (renderNow && !missingDest) {
            queue.render();
            return "Rendered " + jobs.length + (jobs.length === 1 ? " item" : " items") + " (" + spec.label + ").";
        }
        var scopeLabel = jobs.length === 1 && jobs[0].workArea ? "work area" : (jobs.length === 1 ? "clip" : "clips");
        return "Queued " + jobs.length + " " + scopeLabel + " (" + spec.label + ")" +
            (skipped ? " (skipped " + skipped + " outside comp)" : "") +
            (missingDest ? ". Set Output To in Render Queue." : ".");
    }

    function sequenceLayers() {
        var comp = activeComp();
        var layers = comp.selectedLayers;
        if (layers.length < 2) throw new Error("Select at least two layers to sequence.");
        var nextTime = layers[0].inPoint;
        var plan = [];
        for (var i = 0; i < layers.length; i++) {
            var layer = layers[i];
            if (layer.locked) throw new Error("Unlock selected layers before sequencing.");
            var end = nextTime + layer.outPoint - layer.inPoint;
            var start = layer.startTime + nextTime - layer.inPoint;
            if (start < -10800 || start > 10800 || end > 10800) throw new Error("The sequence exceeds After Effects' three-hour timeline limit.");
            plan.push({ layer: layer, start: start, inPoint: nextTime, outPoint: end });
            nextTime = end;
        }
        var duration = Math.ceil(nextTime / comp.frameDuration - 0.00001) * comp.frameDuration;
        return undo("Sequence Layers", function () {
            var extended = duration > comp.duration + 0.00001;
            if (extended) {
                var fullWorkArea = comp.workAreaStart === 0 && Math.abs(comp.workAreaDuration - comp.duration) < comp.frameDuration / 2;
                comp.duration = duration;
                if (fullWorkArea) comp.workAreaDuration = duration;
            }
            for (var j = 1; j < plan.length; j++) {
                var move = plan[j];
                move.layer.startTime = move.start;
                setLayerSpan(move.layer, move.inPoint, move.outPoint);
            }
            return "Sequenced " + plan.length + " layers." + (extended ? " Extended the composition to fit." : "");
        });
    }

    function openCompDialog(settings) {
        if (settings) activeComp().openInViewer();
        var name = settings ? "Composition Settings" : "New Composition";
        var id = app.findMenuCommandId(name + "...") || app.findMenuCommandId(name + "\u2026") || (settings ? 2007 : 2000);
        app.executeCommand(id);
        return "Opened " + name + ".";
    }

    function precomposeLayers(separate) {
        var comp = activeComp();
        var layers = comp.selectedLayers;
        if (!layers.length) throw new Error("Select layers to precompose.");
        layers.sort(function (a, b) { return a.index - b.index; });
        for (var i = 0; i < layers.length; i++) {
            if (layers[i].locked) throw new Error("Unlock selected layers before precomposing.");
        }
        return undo(separate ? "Precompose Separately" : "Precompose Together", function () {
            if (!separate) return "Created " + precomposeTrimmed(comp, layers).source.name + ".";
            var replacements = [];
            for (var j = layers.length - 1; j >= 0; j--) replacements.push(precomposeTrimmed(comp, [layers[j]]));
            for (var k = 0; k < replacements.length; k++) replacements[k].selected = true;
            return "Created " + replacements.length + " trimmed precomp" + (replacements.length === 1 ? "." : "s.");
        });
    }

    function precomposeTrimmed(comp, layers) {
        var indexes = [];
        var start = Infinity;
        var end = -Infinity;
        for (var i = 0; i < layers.length; i++) {
            indexes.push(layers[i].index);
            start = Math.min(start, layers[i].inPoint);
            end = Math.max(end, layers[i].outPoint);
        }
        var name = layers[0].name + " - Precomp";
        var precomp = comp.layers.precompose(indexes, name, true);
        precomp.frameRate = comp.frameRate;
        for (var j = 1; j <= precomp.numLayers; j++) {
            var inner = precomp.layer(j);
            var innerIn = inner.inPoint - start;
            var innerOut = inner.outPoint - start;
            inner.startTime -= start;
            setLayerSpan(inner, innerIn, innerOut);
        }
        precomp.displayStartTime = 0;
        precomp.duration = Math.max(comp.frameDuration, end - start);
        precomp.workAreaStart = 0;
        precomp.workAreaDuration = precomp.duration;
        for (var k = 1; k <= comp.numLayers; k++) {
            var outer = comp.layer(k);
            if (outer.source !== precomp) continue;
            outer.startTime = start;
            setLayerSpan(outer, start, end);
            outer.selected = true;
            return outer;
        }
        throw new Error("After Effects did not return the precomp layer.");
    }

    function constantValue(prop, expected) {
        if (!prop || prop.numKeys || prop.expressionEnabled) return false;
        var value = prop.value;
        if (typeof expected === "number") return Math.abs(value - expected) < 0.00001;
        return Math.abs(value[0] - expected[0]) < 0.00001 && Math.abs(value[1] - expected[1]) < 0.00001;
    }

    function validateUnprecompose(comp, outer) {
        if (outer.locked || !(outer instanceof AVLayer) || !(outer.source instanceof CompItem)) {
            throw new Error("Select unlocked precomp layers to unprecompose.");
        }
        var source = outer.source;
        var transform = outer.property("ADBE Transform Group");
        var position = transform.property("ADBE Position");
        var centered = position.dimensionsSeparated
            ? constantValue(position.getSeparationFollower(0), comp.width / 2) && constantValue(position.getSeparationFollower(1), comp.height / 2)
            : constantValue(position, [comp.width / 2, comp.height / 2]);
        var effects = outer.property("ADBE Effect Parade");
        var masks = outer.property("ADBE Mask Parade");
        var styles = outer.property("ADBE Layer Styles");
        if (source.width !== comp.width || source.height !== comp.height || source.pixelAspect !== comp.pixelAspect ||
            outer.parent || outer.threeDLayer || outer.collapseTransformation || outer.timeRemapEnabled || outer.stretch !== 100 ||
            outer.hasTrackMatte || outer.isTrackMatte || outer.adjustmentLayer || outer.blendingMode !== BlendingMode.NORMAL ||
            (effects && effects.numProperties) || (masks && masks.numProperties) || (styles && styles.canSetEnabled && styles.enabled) || !centered ||
            !constantValue(transform.property("ADBE Anchor Point"), [source.width / 2, source.height / 2]) ||
            !constantValue(transform.property("ADBE Scale"), [100, 100]) ||
            !constantValue(transform.property("ADBE Rotate Z"), 0) || !constantValue(transform.property("ADBE Opacity"), 100) ||
            (outer.hasAudio && !constantValue(outer.property("ADBE Audio Group").property("ADBE Audio Levels"), [0, 0]))) {
            throw new Error("Unprecomp needs a precomp with default transforms and no wrapper effects, masks, retiming or mattes.");
        }
        for (var i = 1; i <= comp.numLayers; i++) {
            if (comp.layer(i).parent === outer) throw new Error("Unparent external layers from the precomp before unprecomposing.");
        }
        if (!source.numLayers) throw new Error("The selected precomp is empty.");
    }

    function unprecompose() {
        var comp = activeComp();
        var wrappers = comp.selectedLayers;
        if (!wrappers.length) throw new Error("Select a precomp to unprecompose.");
        var sources = [];
        var seen = {};
        for (var i = 0; i < wrappers.length; i++) {
            validateUnprecompose(comp, wrappers[i]);
            var source = wrappers[i].source;
            if (!seen[source.id]) {
                sources.push(source);
                seen[source.id] = true;
            }
        }
        return undo("Unprecompose", function () {
            var playhead = comp.time;
            var copies = [];
            try {
                for (var j = 0; j < wrappers.length; j++) copyPrecompContents(comp, wrappers[j], copies);
            } catch (error) {
                for (var k = copies.length - 1; k >= 0; k--) {
                    copies[k].locked = false;
                    copies[k].remove();
                }
                throw error;
            }
            for (var w = 0; w < wrappers.length; w++) wrappers[w].remove();
            var shared = 0;
            for (var p = 0; p < sources.length; p++) {
                if (!sources[p].usedIn.length) sources[p].remove();
                else shared++;
            }
            for (var c = 0; c < copies.length; c++) if (!copies[c].locked) copies[c].selected = true;
            if (app.project.activeItem !== comp) comp.openInViewer();
            comp.time = playhead;
            return "Unprecomposed " + copies.length + " layers." + (shared ? " Kept " + shared + " source comp(s) used elsewhere." : " Removed the unused source comps.");
        });
    }

    function copyLayerInto(comp, inner, known) {
        var failure;
        try { inner.copyToComp(comp); }
        catch (error) { failure = error; }
        var copies = [];
        for (var j = 1; j <= comp.numLayers; j++) {
            var candidate = comp.layer(j);
            if (!known[candidate.id]) copies.push(candidate);
        }
        if (failure || copies.length !== 1) {
            for (var k = copies.length - 1; k >= 0; k--) {
                copies[k].locked = false;
                copies[k].remove();
            }
            throw failure || new Error("After Effects did not return one copy of " + inner.name + ".");
        }
        var copy = copies[0];
        known[copy.id] = true;
        return copy;
    }

    function copyPrecompContents(comp, outer, allCopies) {
        var source = outer.source;
        var copies = [];
        var hasSolo = false;
        var known = {};
        for (var k = 1; k <= comp.numLayers; k++) known[comp.layer(k).id] = true;
        for (var i = 1; i <= source.numLayers; i++) if (source.layer(i).solo) hasSolo = true;
        for (var j = 1; j <= source.numLayers; j++) {
            var inner = source.layer(j);
            var copy = copyLayerInto(comp, inner, known);
            allCopies.push(copy);
            copies[j] = copy;
            copy.locked = false;
            if (copy.name !== inner.name) copy.name = inner.name;
            copy.moveBefore(outer);
            if (copy.parent) copy.setParentWithJump();
            copy.startTime = outer.startTime + inner.startTime;
            var start = Math.max(outer.inPoint, outer.startTime, outer.startTime + inner.inPoint);
            var end = Math.min(outer.outPoint, outer.startTime + source.duration, outer.startTime + inner.outPoint);
            var participates = end > start && (!hasSolo || inner.solo);
            if (end > start) setLayerSpan(copy, start, end);
            var av = copy instanceof AVLayer || isVisualLayer(copy);
            if (av && copy.hasAudio) copy.audioEnabled = participates && outer.audioEnabled && inner.audioEnabled;
            copy.enabled = participates && outer.enabled && inner.enabled;
            copy.solo = outer.solo && participates && (copy.enabled || (av && copy.audioEnabled));
        }
        for (var k = 1; k <= source.numLayers; k++) {
            var original = source.layer(k);
            var result = copies[k];
            if (original.parent) result.setParentWithJump(copies[original.parent.index]);
            if (isVisualLayer(original) && original.hasTrackMatte) {
                if (typeof result.setTrackMatte === "function" && original.trackMatteLayer) {
                    result.setTrackMatte(copies[original.trackMatteLayer.index], original.trackMatteType);
                } else result.trackMatteType = original.trackMatteType;
            }
            result.locked = original.locked;
        }
    }

    function addTracking() {
        var selected = activeComp().selectedLayers;
        var text = [];
        for (var i = 0; i < selected.length; i++) {
            if (selected[i].matchName === "ADBE Text Layer" && !selected[i].locked) text.push(selected[i]);
        }
        if (!text.length) throw new Error("Select an unlocked text layer.");
        return undo("Text Tracking", function () {
            for (var j = 0; j < text.length; j++) {
                var animators = text[j].property("ADBE Text Properties").property("ADBE Text Animators");
                var amount = null;
                for (var a = 1; a <= animators.numProperties && !amount; a++) {
                    amount = animators.property(a).property("ADBE Text Animator Properties").property("ADBE Text Tracking Amount");
                }
                if (!amount) {
                    var animator = animators.addProperty("ADBE Text Animator");
                    animator.name = "Tracking";
                    var selectors = animator.property("ADBE Text Selectors");
                    if (!selectors.numProperties) selectors.addProperty("ADBE Text Selector");
                    var properties = animator.property("ADBE Text Animator Properties");
                    properties.addProperty("ADBE Text Tracking Amount");
                    if (!properties.property("ADBE Text Track Type") && properties.canAddProperty("ADBE Text Track Type")) {
                        properties.addProperty("ADBE Text Track Type");
                    }
                    amount = properties.property("ADBE Text Tracking Amount");
                    amount.setValue(0);
                }
                amount.selected = true;
            }
            return "Tracking Amount is ready on " + text.length + (text.length === 1 ? " text layer." : " text layers.");
        });
    }

    function setOverlay() {
        var selected = activeComp().selectedLayers;
        var layers = [];
        for (var i = 0; i < selected.length; i++) {
            if (isVisualLayer(selected[i]) && !selected[i].nullLayer && !selected[i].locked) layers.push(selected[i]);
        }
        if (!layers.length) throw new Error("Select an unlocked visual layer.");
        return undo("Overlay Blend Mode", function () {
            for (var j = 0; j < layers.length; j++) layers[j].blendingMode = BlendingMode.OVERLAY;
            return "Set Overlay on " + layers.length + (layers.length === 1 ? " layer." : " layers.");
        });
    }

    function audioKeyframes() {
        var selected = activeComp().selectedLayers;
        if (!selected.length) throw new Error("Select a layer with audio.");
        var hasAudio = false;
        var enabledAudio = false;
        for (var i = 0; i < selected.length; i++) {
            if (selected[i].hasAudio) {
                hasAudio = true;
                if (selected[i].audioEnabled) enabledAudio = true;
            }
        }
        if (!hasAudio) throw new Error("Select a layer with audio to convert to keyframes.");
        if (!enabledAudio) throw new Error("Enable audio on a selected layer before converting to keyframes.");
        var command = app.findMenuCommandId("Convert Audio to Keyframes");
        if (!command) throw new Error("After Effects could not locate Convert Audio to Keyframes.");
        app.executeCommand(command);
        return "Converted audio to keyframes.";
    }

    function splitSceneNative() {
        var comp = activeComp();
        var selected = comp.selectedLayers;
        if (!selected.length) throw new Error("Select a video layer to run Scene Edit Detection.");
        var valid = false;
        for (var i = 0; i < selected.length; i++) {
            var layer = selected[i];
            if (!layer.locked && layer instanceof AVLayer && layer.hasVideo && !layer.nullLayer) {
                valid = true;
                break;
            }
        }
        if (!valid) throw new Error("Select an unlocked video or precomp layer for Scene Edit Detection.");
        var command = app.findMenuCommandId("Scene Edit Detection...") ||
            app.findMenuCommandId("Scene Edit Detection\u2026");
        if (!command) throw new Error("After Effects could not locate Scene Edit Detection.");
        try { comp.openInViewer(); } catch (_) {}
        app.executeCommand(command);
        return "Opened Scene Edit Detection.";
    }

    function enableFrameBlending() {
        var comp = activeComp();
        var selected = comp.selectedLayers;
        if (!selected.length) throw new Error("Select layers to enable Pixel Motion frame blending.");
        var layers = [];
        for (var i = 0; i < selected.length; i++) {
            var layer = selected[i];
            if (layer.locked || !(layer instanceof AVLayer) || layer.nullLayer || !layer.hasVideo) continue;
            if (layer.source instanceof FootageItem && layer.source.mainSource && layer.source.mainSource.isStill) continue;
            layers.push(layer);
        }
        if (!layers.length) throw new Error("Select an unlocked video or precomp layer that supports frame blending.");
        return undo("Pixel Motion Frame Blending", function () {
            var applied = 0;
            for (var j = 0; j < layers.length; j++) {
                try {
                    layers[j].frameBlendingType = FrameBlendingType.PIXEL_MOTION;
                    if (layers[j].frameBlendingType === FrameBlendingType.PIXEL_MOTION) applied++;
                } catch (_) {}
            }
            if (!applied) throw new Error("None of the selected layers support Pixel Motion frame blending.");
            comp.frameBlending = true;
            return "Enabled Pixel Motion on " + applied + (applied === 1 ? " layer." : " layers.");
        });
    }

    function enableMotionBlur() {
        var comp = activeComp();
        var selected = comp.selectedLayers;
        if (!selected.length) throw new Error("Select layers to enable motion blur.");
        var layers = [];
        for (var i = 0; i < selected.length; i++) {
            var layer = selected[i];
            if (isVisualLayer(layer) && !layer.nullLayer && !layer.locked) layers.push(layer);
        }
        if (!layers.length) throw new Error("Select an unlocked visual layer to enable motion blur.");
        return undo("Enable Motion Blur", function () {
            var applied = 0;
            for (var j = 0; j < layers.length; j++) {
                try {
                    layers[j].motionBlur = true;
                    if (layers[j].motionBlur) applied++;
                } catch (_) {}
            }
            if (!applied) throw new Error("None of the selected layers support motion blur.");
            comp.motionBlur = true;
            return "Enabled motion blur on " + applied + (applied === 1 ? " layer." : " layers.");
        });
    }

    function setLayerSpan(layer, start, end) {
        if (start >= layer.outPoint) layer.outPoint = end;
        layer.inPoint = start;
        layer.outPoint = end;
    }

    function run(action, args) {
        try {
            var result;
            switch (action) {
            case "create": result = createLayer(args[0], args[1]); break;
            case "align": result = align(args[0], args[1]); break;
            case "pickPresets": result = pickPresets(); break;
            case "applyPreset": result = applyPreset(decodeURIComponent(args[0]), args[1]); break;
            case "applyCurve": result = applyCurve(args[0], args[1], args[2], args[3], args[4]); break;
            case "readCurve": result = readCurve(); break;
            case "selectedClip": result = selectedClip(); break;
            case "markDetectedFrames": result = markDetectedFrames(args[0], args[1]); break;
            case "regroupFrames": result = regroupFrames(); break;
            case "clearDiskCache": result = clearDiskCache(); break;
            case "exportRenderQueue": result = exportRenderQueue(args[0], args[1], args[2]); break;
            case "chooseExportFolder":
                var directory = new Folder(decodeURIComponent(args[0]));
                var chosen = directory.exists ? directory.selectDlg("Select Output To folder") : Folder.selectDialog("Select Output To folder");
                result = chosen ? encodeURIComponent(chosen.fsName) : "";
                break;
            case "newComp": result = openCompDialog(false); break;
            case "compSettings": result = openCompDialog(true); break;
            case "sequenceLayers": result = sequenceLayers(); break;
            case "precomposeLayers": result = precomposeLayers(args[0]); break;
            case "unprecompose": result = unprecompose(); break;
            case "addTracking": result = addTracking(); break;
            case "setOverlay": result = setOverlay(); break;
            case "audioKeyframes": result = audioKeyframes(); break;
            case "splitSceneNative": result = splitSceneNative(); break;
            case "enableFrameBlending": result = enableFrameBlending(); break;
            case "enableMotionBlur": result = enableMotionBlur(); break;
            default: throw new Error("Unknown FourthWall action.");
            }
            return "OK:" + result;
        } catch (error) {
            return "ERR:" + (error.message || error.toString());
        }
    }

    return { run: run };
}());
